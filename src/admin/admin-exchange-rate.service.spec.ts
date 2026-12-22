import { AdminExchangeRateService } from './admin-exchange-rate.service';
import { EURC_ISSUER, HORIZON_URL, USDC_ISSUER } from '../common/stellar-network';

const book = (bid: string, ask: string) => ({
  bids: [{ price: bid }],
  asks: [{ price: ask }],
});

describe('AdminExchangeRateService.liveRates', () => {
  let service: AdminExchangeRateService;
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    service = new AdminExchangeRateService();
    fetchMock = jest.spyOn(global, 'fetch');
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const respond = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

  it('returns XLM and EURC mid rates from their respective order books', async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('selling_asset_type=native')) return respond(book('0.10', '0.12'));
      if (url.includes(`selling_asset_code=EURC&selling_asset_issuer=${EURC_ISSUER}`)) {
        return respond(book('1.08', '1.10'));
      }
      throw new Error(`unexpected url ${url}`);
    });

    const result = await service.liveRates();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls.every((u) => u.startsWith(`${HORIZON_URL}/order_book?`))).toBe(true);
    expect(urls.every((u) => u.includes(`buying_asset_issuer=${USDC_ISSUER}`))).toBe(true);
    expect(result).toEqual({
      xlm: { rate: '0.1100000', reachable: true },
      eurc: { rate: '1.0900000', reachable: true },
    });
  });

  it('reports one book unreachable without failing the other', async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('selling_asset_type=native')) throw new Error('timeout');
      return respond(book('1.08', '1.10'));
    });

    const result = await service.liveRates();

    expect(result.xlm).toEqual({ rate: null, reachable: false });
    expect(result.eurc).toEqual({ rate: '1.0900000', reachable: true });
  });
});
