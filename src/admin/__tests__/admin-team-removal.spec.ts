import { NotFoundException } from '@nestjs/common';
import { AdminTeamService } from '../admin-team.service';
import { AdminController, removeTeamMemberSchema } from '../admin.controller';
import { pool } from '../../db/pool';
import { ZodValidationPipe } from '../../zod-validation.pipe';

jest.mock('../../db/pool', () => ({
  pool: { query: jest.fn() },
}));

describe('AdminTeamService.removeMember', () => {
  const service = new AdminTeamService();
  const mockQuery = pool.query as jest.Mock;

  beforeEach(() => {
    mockQuery.mockReset();
  });

  it('returns the removed member id, email and role from the DELETE', async () => {
    mockQuery.mockResolvedValue({ rows: [{ id: 'm-1', email: 'removed@example.com', role: 'owner' }] });

    const removed = await service.removeMember('merchant-1', 'm-1');

    expect(removed).toEqual({ id: 'm-1', email: 'removed@example.com', role: 'owner' });
    const [sql, values] = mockQuery.mock.calls[0];
    expect(sql).toContain('RETURNING id, email, role');
    expect(values).toEqual(['m-1', 'merchant-1']);
  });

  it('throws NotFoundException when no row matched', async () => {
    mockQuery.mockResolvedValue({ rows: [] });
    await expect(service.removeMember('merchant-1', 'missing')).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('AdminController.adminRemoveTeamMember', () => {
  const adminTeam = { removeMember: jest.fn() };
  const actions = { log: jest.fn() };
  let controller: AdminController;

  beforeEach(() => {
    adminTeam.removeMember.mockReset();
    actions.log.mockReset();
    adminTeam.removeMember.mockResolvedValue({ id: 'm-1', email: 'removed@example.com', role: 'admin' });
    actions.log.mockResolvedValue(undefined);
    // Constructor has 22 dependencies; actions is index 1 and adminTeam index 21.
    const args: unknown[] = new Array(22).fill(undefined);
    args[1] = actions;
    args[21] = adminTeam;
    controller = new (AdminController as any)(...args);
  });

  it('logs memberId, email, role and the optional reason in admin_actions detail', async () => {
    const req = { admin: { id: 'admin-1' } } as any;
    const res = await controller.adminRemoveTeamMember('merchant-1', 'm-1', req, {
      reason: 'compromised account',
    });

    expect(res).toEqual({ ok: true });
    expect(adminTeam.removeMember).toHaveBeenCalledWith('merchant-1', 'm-1');
    expect(actions.log).toHaveBeenCalledWith(
      'admin-1',
      'merchant.team.remove-member',
      'merchant',
      'merchant-1',
      { memberId: 'm-1', email: 'removed@example.com', role: 'admin', reason: 'compromised account' },
    );
  });

  it('logs memberId, email and role without a reason when the body is omitted', async () => {
    const req = { admin: { id: 'admin-1' } } as any;
    await controller.adminRemoveTeamMember('merchant-1', 'm-1', req, {});

    const detail = actions.log.mock.calls[0][4];
    expect(detail).toEqual({ memberId: 'm-1', email: 'removed@example.com', role: 'admin' });
    expect(Object.prototype.hasOwnProperty.call(detail, 'reason')).toBe(false);
  });
});

describe('removeTeamMemberSchema validation', () => {
  const pipe = new ZodValidationPipe(removeTeamMemberSchema);

  it('accepts an omitted body and an empty object', () => {
    expect(pipe.transform(undefined)).toBeUndefined();
    expect(pipe.transform({})).toEqual({});
  });

  it('accepts a reason up to 500 characters and rejects longer ones', () => {
    expect(pipe.transform({ reason: 'compromised account' })).toEqual({ reason: 'compromised account' });
    expect(() => pipe.transform({ reason: 'x'.repeat(500) })).not.toThrow();
    expect(() => pipe.transform({ reason: 'x'.repeat(501) })).toThrow();
  });
});
