import type { MailAdmission, MailBudgetService, MailDoor } from './mail-budget.service';

/** A budget that admits everything, for unit tests of the doors. `proven` is what it says of every address. */
export function openMailBudget(proven = false): MailBudgetService {
  return {
    admit: jest.fn(async (request: { to: string; door: MailDoor }): Promise<MailAdmission | null> => ({
      to: request.to,
      door: request.door,
      proven,
    })),
    isProven: jest.fn(async () => proven),
  } as unknown as MailBudgetService;
}

/** A budget that is spent: every door must answer as usual and send nothing. */
export function spentMailBudget(): MailBudgetService {
  return {
    admit: jest.fn(async () => null),
    isProven: jest.fn(async () => false),
  } as unknown as MailBudgetService;
}
