import { AdminController } from './admin.controller';
import { AdminActionsService } from './admin-actions.service';
import { AdminBlockchainService } from './admin-blockchain.service';
import type { AuthedAdminRequest } from '../admin-auth/admin-auth.guard';

// #530: allowlist-tokens submits on-chain set_token_allowed txs, so every call
// must leave exactly one admin_actions row carrying the per-token outcomes.
describe('AdminController.allowlistChannelTokens audit logging (#530)', () => {
  const outcome = {
    channelContractId: 'CCHANNEL',
    results: [
      { currency: 'USDC', tokenAddress: 'CUSDC', success: true, transaction: 'hash-usdc' },
      { currency: 'EURC', tokenAddress: 'CEURC', success: false, errorReason: 'tx_failed' },
      { currency: 'XLM', tokenAddress: 'CXLM', success: true, transaction: 'hash-xlm' },
    ],
  };

  function build() {
    const actions = { log: jest.fn().mockResolvedValue(undefined) } as unknown as AdminActionsService;
    const blockchain = {
      allowlistChannelTokens: jest.fn().mockResolvedValue(outcome),
    } as unknown as AdminBlockchainService;
    // AdminController's constructor takes 22 collaborators in this order
    // (merchants, actions, stats, ..., blockchain, ..., adminTeam). Only
    // `actions` (index 1) and `blockchain` (index 10) are used by this route;
    // every other slot is an inert placeholder.
    const none = {} as never;
    const controller = new AdminController(
      none, actions, none, none, none, none, none, none, none, none,
      blockchain,
      none, none, none, none, none, none, none, none, none, none, none,
    );
    return { controller, actions, blockchain };
  }

  it('writes one admin_actions row with per-token results for each call', async () => {
    const { controller, actions } = build();
    const req = { admin: { id: 'admin-1' } } as unknown as AuthedAdminRequest;

    const result = await controller.allowlistChannelTokens(req);

    expect(result).toEqual(outcome);
    expect(actions.log).toHaveBeenCalledTimes(1);
    expect(actions.log).toHaveBeenCalledWith('admin-1', 'channel.allowlist-tokens', 'contract', 'CCHANNEL', {
      results: outcome.results,
    });
  });

  it('logs again on every re-run', async () => {
    const { controller, actions } = build();
    const req = { admin: { id: 'admin-1' } } as unknown as AuthedAdminRequest;

    await controller.allowlistChannelTokens(req);
    await controller.allowlistChannelTokens(req);

    expect(actions.log).toHaveBeenCalledTimes(2);
  });
});
