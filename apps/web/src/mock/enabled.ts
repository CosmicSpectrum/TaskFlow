/**
 * Mock mode is off by default: the app talks to the real API. `?mock=1` (or building with
 * `VITE_API_MOCK=1`) switches this tab to sample data until `?mock=0`; `&scenario=` picks a state:
 * `nokey`, `empty`, `slow`, `error`, `ratelimit` or `conflict`.
 */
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
  const flag = sessionStorage.getItem(FLAG);
  return flag === null ? import.meta.env.VITE_API_MOCK === '1' : flag === '1';
}

export function mockScenario(): string | null {
  return sessionStorage.getItem(SCENARIO);
}
