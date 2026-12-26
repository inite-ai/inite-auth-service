import { Injectable } from '@nestjs/common';
import { SettingsService } from './settings/settings.service';
import { ethers } from 'ethers';

/** `isValidSignature(bytes32,bytes)` answers this when the signature is good (EIP-1271). */
const ERC1271_MAGIC = '0x1626ba7e';
/**
 * The whole answer of a contract that says yes: the four bytes in one ABI
 * word. The value is also the selector of the question, so an address that
 * answers with what it was sent (the identity precompile, a fallback that
 * echoes) begins with it. Such an answer is longer than one word and is not a
 * yes.
 */
const ERC1271_YES = ERC1271_MAGIC + '00'.repeat(28);
const saysYes = (answer: string): boolean => answer.toLowerCase() === ERC1271_YES;
/** The last 32 bytes of a signature from a wallet that may not be deployed yet (ERC-6492). */
const ERC6492_SUFFIX =
  '6492649264926492649264926492649264926492649264926492649264926492';
/** Multicall3: the same address on every chain it is deployed to. */
const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11';
/** A passkey wallet's wrapped signature runs to a few kilobytes; nothing honest is larger. */
export const MAX_SIGNATURE_HEX = 2 + 2 * 8192;
const RPC_TIMEOUT_MS = 5000;

const WALLET = new ethers.Interface([
  'function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)',
]);
const MULTICALL = new ethers.Interface([
  'function aggregate3((address target, bool allowFailure, bytes callData)[] calls) payable returns ((bool success, bytes returnData)[])',
]);

/**
 * Did this address sign this text?
 *
 * An ordinary key is checked here, with no network. A wallet that is a
 * contract (Coinbase Smart Wallet, Safe) has no key to recover: the contract
 * itself is asked, on the one chain named by the runtime setting
 * `EVM_SIGNATURE_RPC_URL` (admin → settings). Without it only ordinary keys
 * pass, as before.
 *
 * One chain, on purpose. The same address can be a different contract with
 * different owners on another chain, so "valid somewhere" is not ownership.
 *
 * A wallet that is not deployed yet signs with its deployment attached
 * (ERC-6492). The deployment and the question are simulated together in one
 * read-only call through Multicall3; nothing is sent and nothing is paid.
 */
@Injectable()
export class EvmSignatureService {
  constructor(private readonly settings: SettingsService) {}

  async signedBy(
    address: string,
    message: string,
    signature: string,
  ): Promise<boolean> {
    if (!ethers.isHexString(signature) || signature.length > MAX_SIGNATURE_HEX) {
      return false;
    }
    try {
      const signer = ethers.verifyMessage(message, signature);
      if (signer.toLowerCase() === address.toLowerCase()) return true;
    } catch {
      // Not a 65-byte key signature: it may be a contract's.
    }
    if (!this.rpcUrl()) return false;
    try {
      return await this.contractSays(address, ethers.hashMessage(message), signature);
    } catch {
      // The chain did not answer, or the address is not such a contract: not proven.
      return false;
    }
  }

  private async contractSays(
    address: string,
    hash: string,
    signature: string,
  ): Promise<boolean> {
    if (!signature.toLowerCase().endsWith(ERC6492_SUFFIX)) {
      const answer = await this.call(
        address,
        WALLET.encodeFunctionData('isValidSignature', [hash, signature]),
      );
      return saysYes(answer);
    }

    const [factory, deploy, inner] = ethers.AbiCoder.defaultAbiCoder().decode(
      ['address', 'bytes', 'bytes'],
      ethers.dataSlice(signature, 0, ethers.dataLength(signature) - 32),
    ) as unknown as [string, string, string];
    const answer = await this.call(
      MULTICALL3,
      MULTICALL.encodeFunctionData('aggregate3', [
        [
          // Fails when the wallet is already deployed, which is fine.
          { target: factory, allowFailure: true, callData: deploy },
          {
            target: address,
            allowFailure: true,
            callData: WALLET.encodeFunctionData('isValidSignature', [hash, inner]),
          },
        ],
      ]),
    );
    const [results] = MULTICALL.decodeFunctionResult('aggregate3', answer) as unknown as [
      Array<{ success: boolean; returnData: string }>,
    ];
    const asked = results[1];
    return asked?.success === true && saysYes(asked.returnData);
  }

  /** Read on every check, so a change in the admin applies at once. */
  private rpcUrl(): string {
    return this.settings.value('EVM_SIGNATURE_RPC_URL');
  }

  /** One read-only `eth_call`. Its own method so that tests can stand in for the chain. */
  protected async call(to: string, data: string): Promise<string> {
    const response = await fetch(this.rpcUrl(), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'eth_call',
          params: [{ to, data }, 'latest'],
        }),
        // A sign-in must not wait on a slow node.
        signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });
    const body = (await response.json()) as { result?: unknown };
    if (typeof body.result !== 'string') throw new Error('eth_call failed');
    return body.result;
  }
}
