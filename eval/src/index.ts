/** `pnpm eval`: runs the approved questions and prints the report (D12). See `eval/README.md`. */
import { parseArgs } from 'node:util';

import { type Clock, type Logger, createModelProvider } from '@kb/core';
import { loadSeedArticles, resolveDataDir } from '@kb/db';
import { type Config, isLlmConfigured, parseConfig } from '@kb/shared';

import { loadChanges } from './changes.ts';
import { createCoreSystem } from './core-system.ts';
import { createFakeJudgeModels, createFakeSystem } from './fake.ts';
import { createJudge } from './judge.ts';
import { type EvalCase, loadQuestions, selectCases } from './questions.ts';
import { buildReport, formatReport, writeJsonReport } from './report.ts';
import { runEval } from './runner.ts';
import { turnStatus } from './score.ts';
import type { EvalSystem } from './system.ts';
import { meterModels } from './usage.ts';

const USAGE = `Usage: pnpm eval [--only q14,q15] [--repeat N] [--concurrency N] [--fake]

  --only         run only these question ids
  --repeat       run everything N times and report how stable each question is
  --concurrency  questions run in parallel (default 1)
  --fake         scripted answers and judge: no key and no database needed`;

const NO_KEY = `pnpm eval calls the real models and needs GOOGLE_API_KEY.
Set it in .env (see .env.example) or in the environment.
To try the harness without a key: pnpm eval --fake`;

/** The date the expected answers were written for: q15 depends on January 15, 2027 being ahead. */
const EVAL_TODAY = new Date('2026-12-07T12:00:00.000Z');

/** Starts at `EVAL_TODAY` and moves on, so rows written one after another keep their order. */
const evalClock: Clock = { now: () => new Date(EVAL_TODAY.getTime() + performance.now()) };

function positiveInt(value: string, flag: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${flag} must be a positive whole number`);
  return n;
}

function parseCli(argv: string[]) {
  const { values } = parseArgs({
    // pnpm passes a literal `--` through.
    args: argv.filter((arg) => arg !== '--'),
    options: {
      only: { type: 'string' },
      repeat: { type: 'string', default: '1' },
      concurrency: { type: 'string', default: '1' },
      fake: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  return {
    only:
      values.only
        ?.split(',')
        .map((id) => id.trim())
        .filter(Boolean) ?? [],
    repeat: positiveInt(values.repeat, '--repeat'),
    concurrency: positiveInt(values.concurrency, '--concurrency'),
    fake: values.fake,
    help: values.help,
  };
}

/** Only warnings and errors: the report is the output. */
const stderrLogger: Logger = (() => {
  const log = (level: string) => (entry: string | Record<string, unknown>, text?: string) => {
    if (typeof entry === 'string') return console.error(`[${level}] ${entry}`);
    const cause = entry.err instanceof Error ? `: ${entry.err.message}` : '';
    console.error(`[${level}] ${text ?? ''}${cause}`);
  };
  const logger: Logger = {
    debug: () => {},
    info: () => {},
    warn: log('warn'),
    error: log('error'),
    child: () => logger,
  };
  return logger;
})();

async function setUp(fake: boolean, config: Config, cases: EvalCase[]) {
  const dataDir = resolveDataDir({ DATA_DIR: config.DATA_DIR });
  if (fake) {
    const meter = meterModels(createFakeJudgeModels());
    const system: EvalSystem = createFakeSystem(cases, await loadSeedArticles(dataDir));
    return { system, meter, models: { judge: meter.models.modelName('judge') } };
  }
  const meter = meterModels(createModelProvider(config));
  const system = createCoreSystem({
    config,
    models: meter.models,
    clock: evalClock,
    logger: stderrLogger,
    feed: await loadChanges(dataDir),
  });
  const models = {
    answer: config.MODEL_ANSWER,
    screen: config.MODEL_SCREEN,
    draft: config.MODEL_DRAFT,
    judge: config.MODEL_JUDGE,
    embeddings: config.MODEL_EMBEDDINGS,
  };
  return { system, meter, models };
}

async function main(): Promise<number> {
  const options = parseCli(process.argv.slice(2));
  if (options.help) {
    console.log(USAGE);
    return 0;
  }
  const config = parseConfig(process.env);
  if (!options.fake && !isLlmConfigured(config)) {
    console.error(NO_KEY);
    return 1;
  }

  const cases = selectCases(await loadQuestions(), options.only);
  const { system, meter, models } = await setUp(options.fake, config, cases);
  const startedAt = new Date().toISOString();

  const result = await runEval({
    cases,
    system,
    judge: createJudge(meter.models),
    today: () => evalClock.now(),
    repeat: options.repeat,
    concurrency: options.concurrency,
    onResult: (turn) => console.error(`  ${turn.label}  ${turnStatus(turn)}`),
  });

  const report = buildReport(
    {
      mode: options.fake ? 'fake' : 'real',
      startedAt,
      today: EVAL_TODAY.toISOString().slice(0, 10),
      repeat: options.repeat,
      concurrency: options.concurrency,
      models,
    },
    result,
    meter.usage(),
  );
  console.log(`\n${formatReport(report)}`);
  console.log(`\nJSON report: ${await writeJsonReport(report)}`);
  // Failing questions are a result, crashes included; an answer left unjudged is a failed eval.
  return report.summary.evalErrors === 0 ? 0 : 1;
}

try {
  process.exit(await main());
} catch (error) {
  if ((error as { code?: string }).code === 'ECONNREFUSED') {
    console.error('Cannot reach Postgres (EVAL_DATABASE_URL). Start it with: pnpm db:up');
  } else {
    console.error(error instanceof Error ? error.message : error);
  }
  process.exit(1);
}
