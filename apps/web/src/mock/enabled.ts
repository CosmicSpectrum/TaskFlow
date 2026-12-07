/**
 * Mock mode exists only in the dev server and in builds made with `VITE_API_MOCK=1` (C16); a
 * production build contains neither the mock server nor its data. Where it exists it is off in the
 * dev server and on in a mock build; `?mock=1` / `?mock=0` switch this tab, and `&scenario=` picks a
 * state: `nokey`, `empty`, `slow`, `error`, `ratelimit` or `conflict`.
 */
const MOCK_AVAILABLE: boolean = import.meta.env.DEV || import.meta.env.VITE_API_MOCK === '1';

const FLAG = 'kb.mock';
const SCENARIO = 'kb.mockScenario';

export function readMockSwitch(search: string = window.location.search): void {
  const params = new URLSearchParams(search);
  const mock = params.get('mock');
  if (mock !== null) {
    sessionStorage.setItem(FLAG, mock === '0' ? '0' : '1');
    sessionStorage.removeItem(SCENARIO);
  }
  const scenario = params.get('scenario');
  if (scenario !== null) sessionStorage.setItem(SCENARIO, scenario);
}

export function mockEnabled(): boolean {
  if (!MOCK_AVAILABLE) return false;
  const flag = sessionStorage.getItem(FLAG);
  return flag === null ? import.meta.env.VITE_API_MOCK === '1' : flag === '1';
}

export function mockScenario(): string | null {
  return sessionStorage.getItem(SCENARIO);
}
