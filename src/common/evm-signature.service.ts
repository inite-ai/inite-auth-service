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
/** The chain every EVM address exists on; named when no RPC says otherwise. */
const DEFAULT_CHAIN_ID = 1;
/** Writing a challenge waits this long for the chain's id, then names the default. */
const CHAIN_ID_WAIT_MS = 2000;
/** A node's chain id does not change; the setting that names the node can. */
const CHAIN_ID_TTL_MS = 10 * 60 * 1000;
/** A node that did not answer is asked again soon. */
const CHAIN_ID_RETRY_MS = 15 * 1000;

/**
 * The CAIP-2 id of the chain a signed EIP-4361 text names. The text is the
 * one this server issued, so its `Chain ID` line is the server's own word.
 */
export function chainNamedIn(message: string): string {
  const id = /^Chain ID: ([1-9]\d{0,15})$/m.exec(message)?.[1];
  return `eip155:${id ?? DEFAULT_CHAIN_ID}`;
}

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
  /** The last answer, for the RPC URL it came from. */
  private reported?: { url: string; id: number; until: number };
  private asking?: { url: string; answer: Promise<number> };
  protected readonly chainIdWaitMs: number = CHAIN_ID_WAIT_MS;

  constructor(private readonly settings: SettingsService) {}

  /**
   * The id of the chain contract wallets are asked on: what the configured
   * RPC reports, or 1 when none is configured. It is written into the text a
   * wallet signs, so it never throws and never waits long: a node that is
   * slow or down gives the last id it reported, or 1. Remembered per RPC URL,
   * so a change of the setting is followed at once.
   */
  async chainId(): Promise<number> {
    const url = this.rpcUrl();
    if (!url) return DEFAULT_CHAIN_ID;
    if (this.reported?.url === url && this.reported.until > Date.now()) return this.reported.id;
    // Challenges written while the node is being asked share the one question.
    if (this.asking?.url === url) return this.asking.answer;
    const answer = this.learnChainId(url).finally(() => {
      if (this.asking?.answer === answer) this.asking = undefined;
    });
    this.asking = { url, answer };
    return answer;
  }

  private async learnChainId(url: string): Promise<number> {
    const before = this.reported?.url === url ? this.reported.id : DEFAULT_CHAIN_ID;
    let timer: NodeJS.Timeout | undefined;
    try {
      const id = await Promise.race([
        this.askChainId(url),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('eth_chainId timed out')), this.chainIdWaitMs);
        }),
      ]);
      this.reported = { url, id, until: Date.now() + CHAIN_ID_TTL_MS };
    } catch {
      this.reported = { url, id: before, until: Date.now() + CHAIN_ID_RETRY_MS };
    } finally {
      clearTimeout(timer);
    }
    return this.reported.id;
  }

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
    // A sign-in must not wait on a slow node.
    const result = await rpc(this.rpcUrl(), ['eth_call', [{ to, data }, 'latest']], RPC_TIMEOUT_MS);
    if (typeof result !== 'string') throw new Error('eth_call failed');
    return result;
  }

  /** One `eth_chainId`. Its own method for the same reason. */
  protected async askChainId(url: string): Promise<number> {
    const result = await rpc(url, ['eth_chainId', []], this.chainIdWaitMs);
    if (typeof result !== 'string' || !/^0x[0-9a-f]{1,13}$/i.test(result)) {
      throw new Error('eth_chainId failed');
    }
    const id = Number.parseInt(result, 16);
    if (id < 1) throw new Error('eth_chainId failed');
    return id;
  }
}

async function rpc(
  url: string,
  [method, params]: [string, unknown[]],
  timeoutMs: number,
): Promise<unknown> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  return ((await response.json()) as { result?: unknown }).result;
}
