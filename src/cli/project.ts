/**
 * @file The project commands: create, list, delete, set the apps of and register a schema (contract
 * 05; build stage 2). Each takes its inputs as an object and an `io` seam; a failure is a returned
 * `{ ok: false, error }`.
 */
import { defaultSwitches, type Schema, schemaData, schemaProblems } from "../protocol";
import { appIdChars, appsMax, isAppId } from "../protocol/apps";
import type {
  CliIo,
  CliResult,
  CreatedProject,
  CreateProjectInput,
  DeleteProjectInput,
  ListedProject,
  ListProjectsInput,
  RegisterSchemaInput,
  Registry,
  RegistryEntry,
  SetProjectAppsInput
} from "./types";

/**
 * Databases an account may hold on the Free plan (Cloudflare's D1 limits page). Each project costs
 * one per stage, next to one shared database per stage.
 *
 * @example
 * if (held + 1 > freePlanDatabases) return { ok: false, error: `the account holds ${held} databases` };
 */
export const freePlanDatabases = 10;

/**
 * `retention.maxBytes` per plan (N4): 80 % of the plan's database limit, 500 MB Free and 10 GB
 * Paid.
 *
 * @example
 * const retention = { hotDays: 30, months: 13, archive: false, maxBytes: planBytes.free, auditDays: 90 };
 */
export const planBytes = { free: 400_000_000, paid: 8_000_000_000 } as const;

/**
 * The migration files of the package, applied in this order: the game database's, then the
 * shared one's.
 *
 * @example
 * const first = `node_modules/@moku-labs/analytics/migrations/${migrationFiles.game[0]}`;
 */
export const migrationFiles = {
  game: ["game/0001_init.sql", "game/0002_honest_ends.sql"],
  shared: ["shared/0001_init.sql"]
};

const migrationsFolder = "node_modules/@moku-labs/analytics/migrations";

/** The budget divided by this is the share the quarantine and receipt limits start from (1 %). */
const budgetPercentDivisor = 100;

/** The least quarantine rows a project may keep, however small its budget. */
const minQuarantineRows = 10;

/** The least receipt rows a project may keep, however small its budget. */
const minReceiptRows = 100;

/** The row cap of the unique-player table and of each read the console makes (N39, N45). */
const rowCap = 1_000_000;

/** Days a project's records stay in the hot database. */
const hotDays = 30;

/** Months a project's totals stay in the database. */
const retentionMonths = 13;

/** The characters of an ISO timestamp that make its day, `2026-12-07`. */
const isoDayLength = 10;

/** Bytes of randomness in a project id (the text is longer: base64url). */
const projectIdChars = 6;

/** Bytes of randomness in the project key and in the build key. */
const keyChars = 32;

/** One step of `createProject`: what it is, for the failure message, and its work (`""` when done). */
type Step = { what: string; run: () => Promise<string> };

/** Where a statement runs: the stage's shared database, or the local one. */
type Place = { shared: string; stage: string; local?: boolean };

/** The values `createProject` makes; the build key is printed once and kept nowhere. */
type Made = {
  entry: RegistryEntry;
  key: string;
  buildKey: string;
  buildKeyHash: string;
  timeKey: string;
  privateTimeKey: string | undefined;
};

/**
 * Bytes as base64.
 *
 * @param bytes - The bytes.
 * @returns Standard base64 with padding.
 */
function base64(bytes: Uint8Array): string {
  return btoa(String.fromCodePoint(...bytes));
}

/**
 * Bytes as base64url without padding.
 *
 * @param bytes - The bytes.
 * @returns The text.
 */
function base64Url(bytes: Uint8Array): string {
  return base64(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

/**
 * Random bytes as base64url.
 *
 * @param length - Bytes of randomness.
 * @returns The text.
 */
function randomText(length: number): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(length)));
}

/**
 * The name of a resource in a stage, as `@moku-labs/worker` deploys it: the base name in
 * `production`, else `<base>-<stage>`.
 *
 * @param base - The base name.
 * @param stage - The deploy stage.
 * @returns The stage's name.
 */
function stageName(base: string, stage: string): string {
  return stage === "production" ? base : `${base}-${stage}`;
}

/**
 * A text as an SQL literal.
 *
 * @param value - The text.
 * @returns The quoted literal.
 */
function sqlText(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/**
 * Whether a parsed value is a plain object, not a list and not `null`.
 *
 * @param value - The parsed value.
 * @returns True for an object with keys.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Whether a parsed value is a list of texts.
 *
 * @param value - The parsed value.
 * @returns True for an array of strings.
 */
function isTextList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === "string");
}

/**
 * Whether a parsed value is a registry entry, with every field the commands read.
 *
 * @param value - The parsed value.
 * @returns True for an entry.
 */
function isEntry(value: unknown): value is RegistryEntry {
  if (!isRecord(value) || !isRecord(value.d1)) return false;
  const named = typeof value.project === "string" && typeof value.name === "string";
  const d1Named = typeof value.d1.name === "string" && typeof value.d1.binding === "string";
  return named && typeof value.database === "string" && d1Named && isTextList(value.stages);
}

/**
 * Whether a parsed value is the public time key of each stage.
 *
 * @param value - The parsed value.
 * @returns True for an object of texts.
 */
function isTimeKeys(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every(key => typeof key === "string");
}

/**
 * The registry a parsed file holds. A missing `projects` or `timeKeys` is an empty one; a field of
 * the wrong shape makes the whole file no registry.
 *
 * @param parsed - The parsed file.
 * @returns The registry, or `undefined` when the file is not one.
 */
function registryOf(parsed: unknown): Registry | undefined {
  if (!isRecord(parsed)) return undefined;
  const projects = parsed.projects === undefined ? [] : parsed.projects;
  const timeKeys = parsed.timeKeys === undefined ? {} : parsed.timeKeys;
  if (!Array.isArray(projects) || !projects.every(entry => isEntry(entry))) return undefined;
  if (!isTimeKeys(timeKeys)) return undefined;
  return { projects, timeKeys };
}

/** The form of a stage name: 1 to 32 characters of lowercase Latin letters, digits and hyphen. */
const stagePattern = /^[a-z0-9-]{1,32}$/;

/**
 * Why a stage name is refused: it is not 1 to 32 characters of a-z, 0-9 and `-`. The stage goes
 * into database and Worker names, so a command checks it before it reads a file or runs Wrangler.
 *
 * @param stage - The stage as given.
 * @returns The reason, or `undefined` for a good stage.
 * @example
 * stageProblem("Prod"); // '"Prod" is not a stage name (1 to 32 characters of a-z 0-9 -)'
 */
export function stageProblem(stage: string): string | undefined {
  if (stagePattern.test(stage)) return undefined;
  return `${JSON.stringify(stage)} is not a stage name (1 to 32 characters of a-z 0-9 -)`;
}

/**
 * Why a list of app identifiers cannot be a project's: not 1 to `appsMax` of them, one that is not
 * an identifier, or a repeat.
 *
 * @param apps - The list as given.
 * @returns The reason naming the count or the bad id, or `undefined` for a good list.
 */
function appsRefusal(apps: readonly string[]): string | undefined {
  if (apps.length === 0 || apps.length > appsMax) {
    return `apps must hold 1 to ${appsMax} app ids, not ${apps.length}`;
  }
  for (const [index, app] of apps.entries()) {
    if (!isAppId(app)) {
      return `"${app}" is not an app id (1 to ${appIdChars} characters of A-Z a-z 0-9 . _ -)`;
    }
    if (apps.indexOf(app) !== index) return `"${app}" is listed twice in apps`;
  }
  return undefined;
}

/**
 * The registry file, or an empty registry when there is none yet.
 *
 * @param io - The seam.
 * @param path - The registry path.
 * @returns The registry, or the reason it cannot be read.
 */
async function readRegistry(io: CliIo, path: string): Promise<Registry | string> {
  let text: string;
  try {
    text = await io.read(path);
  } catch {
    return { projects: [], timeKeys: {} };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return `${path} is not JSON`;
  }
  return registryOf(parsed) ?? `${path} is not a registry`;
}

/**
 * Refuses a new database past the Free plan's limit, from `wrangler d1 list --json`.
 *
 * @param io - The seam.
 * @returns The reason, or `undefined` when there is room.
 */
async function databaseRoom(io: CliIo): Promise<string | undefined> {
  // A command that cannot start (Wrangler is not on the path) is a failure to report, not a throw.
  let listed: { code: number; stdout: string };
  try {
    listed = await io.run("wrangler", ["d1", "list", "--json"]);
  } catch (error) {
    const reason = error instanceof Error && error.message !== "" ? error.message : "threw";
    return `wrangler d1 list failed (${reason})`;
  }
  if (listed.code !== 0) return "wrangler d1 list failed";

  // A notice line before the JSON is a failure to report, not a throw.
  let parsed: unknown;
  try {
    parsed = JSON.parse(listed.stdout);
  } catch {
    return "wrangler d1 list did not print JSON";
  }
  if (!Array.isArray(parsed)) return "wrangler d1 list did not print a list of databases";
  const held = parsed.length;
  if (held + 1 <= freePlanDatabases) return undefined;
  return `the account holds ${held} databases; the Free plan allows ${freePlanDatabases}`;
}

/**
 * The registry entry of a new project: a fresh id, the d1 key and binding from the name.
 *
 * @param name - The slug.
 * @param registry - The registry, so the id is new.
 * @returns The entry, with no stage yet.
 */
function newEntry(name: string, registry: Registry): RegistryEntry {
  let project = randomText(projectIdChars);
  while (registry.projects.some(entry => entry.project === project)) {
    project = randomText(projectIdChars);
  }
  const database = name.replaceAll(/-(\w)/g, (_, letter: string) => letter.toUpperCase());
  const binding = `DB_${name.toUpperCase().replaceAll("-", "_")}`;
  return { project, name, database, d1: { name, binding }, stages: [] };
}

/**
 * The ECDSA P-256 pair that signs the server time.
 *
 * @returns The public key as SPKI base64 and the private key as PKCS#8 base64.
 */
async function timePair(): Promise<{ timeKey: string; privateTimeKey: string }> {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify"
  ]);
  const spki = await crypto.subtle.exportKey("spki", pair.publicKey);
  const pkcs8 = await crypto.subtle.exportKey("pkcs8", pair.privateKey);
  return { timeKey: base64(new Uint8Array(spki)), privateTimeKey: base64(new Uint8Array(pkcs8)) };
}

/**
 * Makes the values of a project: its entry, the project key, the build key and its hash, and the
 * stage's time key pair when the registry has none.
 *
 * @param input - The project to create.
 * @param registry - The registry.
 * @param place - The stage, or `local`.
 * @returns The values.
 */
async function makeValues(
  input: CreateProjectInput,
  registry: Registry,
  place: string
): Promise<Made> {
  const entry = registry.projects.find(known => known.name === input.name);
  const buildKey = randomText(keyChars);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(buildKey));
  // The stage's own key only: a stage named `constructor` has none, whatever objects inherit.
  const known = Object.hasOwn(registry.timeKeys, place) ? registry.timeKeys[place] : undefined;
  const pair = known ? { timeKey: known, privateTimeKey: undefined } : await timePair();
  return {
    entry: entry ?? newEntry(input.name, registry),
    key: randomText(keyChars),
    buildKey,
    buildKeyHash: base64Url(new Uint8Array(digest)),
    ...pair
  };
}

/**
 * The insert of the `projects` row: keys, the build key's hash, budget, default control and
 * switches, retention, the limits (N1 to N3, N26, N35, N39, N45) and the app identifiers, as JSON
 * in the order given.
 *
 * @param input - The project to create.
 * @param made - The values.
 * @returns The SQL.
 */
function projectRowSql(input: CreateProjectInput, made: Made): string {
  // The day of creation and the limits the budget sets.
  const day = new Date().toISOString().slice(0, isoDayLength);
  const { budget } = input;
  const percent = Math.floor(budget / budgetPercentDivisor);
  const limits = {
    quarantineRows: Math.max(minQuarantineRows, percent),
    metricsRows: budget,
    receipts: Math.max(minReceiptRows, percent),
    uniqueRows: rowCap,
    funnelRead: rowCap,
    playersRead: rowCap,
    forgetRead: rowCap
  };

  // How long the data is kept, and how much of the plan's database it may fill.
  const retention = {
    hotDays,
    months: retentionMonths,
    archive: false,
    maxBytes: planBytes[input.plan],
    auditDays: input.auditDays
  };

  // The values of the row, in the order of its columns.
  const values = [
    sqlText(made.entry.project),
    sqlText(input.name),
    sqlText("active"),
    sqlText(made.entry.database),
    sqlText(JSON.stringify([{ key: made.key, createdAt: day }])),
    sqlText(made.buildKeyHash),
    String(budget),
    sqlText(JSON.stringify({ collect: true, sample: 1, off: [] })),
    sqlText(JSON.stringify(defaultSwitches)),
    sqlText(JSON.stringify(retention)),
    sqlText(JSON.stringify(limits)),
    sqlText(day),
    sqlText(JSON.stringify(input.apps))
  ];
  return `INSERT INTO projects (project, name, status, database, keys, build_key_hash, budget, control, switches, retention, limits, created_at, apps) VALUES (${values.join(", ")})`;
}

/**
 * A step that runs Wrangler.
 *
 * @param io - The seam.
 * @param what - What the step does.
 * @param args - Wrangler's arguments.
 * @param input - Standard input, for a secret.
 * @returns The step.
 */
function wrangler(io: CliIo, what: string, args: string[], input?: string): Step {
  return {
    what,
    run: async () => {
      const { code } = await io.run("wrangler", args, input);
      return code === 0 ? "" : `exit ${code}`;
    }
  };
}

/**
 * The step that writes the registry with the project in its stage and the stage's time key.
 *
 * @param io - The seam.
 * @param input - The project to create.
 * @param registry - The registry as read.
 * @param made - The values.
 * @param place - The stage, or `local`.
 * @returns The step.
 */
function registryStep(
  io: CliIo,
  input: CreateProjectInput,
  registry: Registry,
  made: Made,
  place: string
): Step {
  const entry = { ...made.entry, stages: [...made.entry.stages, place] };
  const others = registry.projects.filter(known => known.name !== input.name);
  const written: Registry = {
    projects: [...others, entry],
    timeKeys: { ...registry.timeKeys, [place]: made.timeKey }
  };
  return writeStep(io, input.registry, written);
}

/**
 * The step that writes the registry file.
 *
 * @param io - The seam.
 * @param path - The registry path.
 * @param written - The registry to write.
 * @returns The step.
 */
function writeStep(io: CliIo, path: string, written: Registry): Step {
  return {
    what: "write the registry",
    run: async () => {
      await io.write(path, `${JSON.stringify(written, undefined, 2)}\n`);
      return "";
    }
  };
}

/**
 * The step that removes a stage from a project's registry entry, and the entry itself when it has
 * no other stage. The stage's time key stays: the pair belongs to the deployment.
 *
 * @param io - The seam.
 * @param path - The registry path.
 * @param registry - The registry as read.
 * @param entry - The project's entry.
 * @param place - The stage, or `local`.
 * @returns The step.
 */
function removeStep(
  io: CliIo,
  path: string,
  registry: Registry,
  entry: RegistryEntry,
  place: string
): Step {
  const stages = entry.stages.filter(stage => stage !== place);
  const kept = stages.length > 0 ? [{ ...entry, stages }] : [];
  const projects = registry.projects.flatMap(known => (known === entry ? kept : [known]));
  return writeStep(io, path, { ...registry, projects });
}

/**
 * The steps on Cloudflare: the database in the EU, the registry, the `projects` row, and the
 * private time key as the Worker secret when the pair is new.
 *
 * @param io - The seam.
 * @param input - The project to create.
 * @param made - The values.
 * @returns The steps before the registry and after it.
 */
function remoteSteps(io: CliIo, input: CreateProjectInput, made: Made): [Step[], Step[]] {
  // The names of the game's database and the shared one on this stage.
  const { stage } = input;
  const database = stageName(made.entry.d1.name, stage);
  const shared = stageName(input.shared, stage);

  // After the registry: the projects row.
  const after = [
    wrangler(io, "insert the projects row", [
      "d1",
      "execute",
      shared,
      "--remote",
      "--command",
      projectRowSql(input, made)
    ])
  ];

  // After the registry, for a new pair: the private time key as the Worker secret.
  if (made.privateTimeKey !== undefined) {
    const name = input.worker === undefined ? [] : ["--name", stageName(input.worker, stage)];
    const args = ["secret", "put", "ANALYTICS_TIME_KEY", ...name];
    after.push(wrangler(io, "store the time key", args, made.privateTimeKey));
  }

  // Before the registry: the database, in the EU.
  const create = ["d1", "create", database, "--jurisdiction=eu"];
  return [[wrangler(io, "create the database", create)], after];
}

/**
 * The steps on the local D1 of `wrangler dev`: both migration folders, then the `projects` row.
 *
 * @param io - The seam.
 * @param input - The project to create.
 * @param made - The values.
 * @returns The steps before the registry and after it.
 */
function localSteps(io: CliIo, input: CreateProjectInput, made: Made): [Step[], Step[]] {
  const folder = input.migrations ?? migrationsFolder;
  const apply = (database: string, files: string[]) =>
    files.map(file =>
      wrangler(io, `apply ${file}`, [
        "d1",
        "execute",
        database,
        "--local",
        "--file",
        `${folder}/${file}`
      ])
    );
  const insert = ["d1", "execute", input.shared, "--local", "--command"];
  return [
    [
      ...apply(made.entry.d1.name, migrationFiles.game),
      ...apply(input.shared, migrationFiles.shared),
      wrangler(io, "insert the projects row", [...insert, projectRowSql(input, made)])
    ],
    []
  ];
}

/**
 * Runs the steps in order; the first failure stops them and says what was already done.
 *
 * @param steps - The steps.
 * @returns The failure, or `undefined`.
 */
async function runSteps(steps: Step[]): Promise<string | undefined> {
  const done: string[] = [];
  for (const step of steps) {
    let failure: string;
    try {
      // oxlint-disable-next-line no-await-in-loop -- each step needs the one before it
      failure = await step.run();
    } catch (error) {
      failure = error instanceof Error && error.message !== "" ? error.message : "threw";
    }
    if (failure !== "") {
      return `${step.what} failed (${failure}); done: ${done.join(", ") || "nothing"}`;
    }
    done.push(step.what);
  }
  return undefined;
}

/**
 * Prints the four values, the build key once, and for a new pair where the private time key goes.
 *
 * @param io - The seam.
 * @param made - The values.
 * @param local - Whether the run is local.
 */
function printValues(io: CliIo, made: Made, local: boolean): void {
  io.print(`project   ${made.entry.project}`);
  io.print(`key       ${made.key}`);
  io.print(`time key  ${made.timeKey}`);
  io.print(`build key ${made.buildKey}`);
  if (made.privateTimeKey === undefined) return;
  if (local) io.print(`ANALYTICS_TIME_KEY=${made.privateTimeKey}`);
  else io.print("the private time key is stored as the Worker secret ANALYTICS_TIME_KEY");
}

/**
 * Creates a game project: refuses, before any read or command, a stage that `stageProblem` refuses
 * (also with `local`) and an `apps` list that is not 1 to 4 valid distinct app ids; refuses a name
 * the registry has for the stage and a database past the account's limit, creates the D1 database in the EU, writes the registry entry and the `projects`
 * row, makes the time key pair when the deployment has none, and prints the project id, the
 * project key, the time key and, once, the build key. Deploys nothing. With `local: true` it makes
 * no Cloudflare call: it applies both migration folders and inserts the rows through
 * `wrangler d1 execute --local`, and prints the private time key as a line for `.dev.vars`.
 *
 * @param input - The project to create.
 * @param io - The command, file and print seam.
 * @returns The project id, the project key and the public time key; the build key is only printed.
 */
export async function createProject(
  input: CreateProjectInput,
  io: CliIo
): Promise<CliResult<CreatedProject>> {
  // Refuse a bad stage and a bad list of apps before anything is read or run.
  const refusal = stageProblem(input.stage) ?? appsRefusal(input.apps);
  if (refusal !== undefined) return { ok: false, error: refusal };

  // Where the project goes, and the registry it is added to.
  const local = input.local === true;
  const place = local ? "local" : input.stage;
  const registry = await readRegistry(io, input.registry);
  if (typeof registry === "string") return { ok: false, error: registry };

  // Refuse a name the stage already has, and a database past the account's limit.
  const known = registry.projects.find(entry => entry.name === input.name);
  if (known?.stages.includes(place)) {
    return { ok: false, error: `${input.name} already exists in ${place}` };
  }
  const isLimitedByPlan = !local && input.plan === "free";
  const full = isLimitedByPlan ? await databaseRoom(io) : undefined;
  if (full !== undefined) return { ok: false, error: full };

  // Make the keys and the steps, the registry write between the two halves.
  const made = await makeValues(input, registry, place);
  const [before, after] = local ? localSteps(io, input, made) : remoteSteps(io, input, made);
  const steps = [...before, registryStep(io, input, registry, made, place), ...after];

  // Run them, then print what the person needs to keep.
  const failed = await runSteps(steps);
  if (failed !== undefined) return { ok: false, error: failed };
  printValues(io, made, local);
  return { ok: true, value: { project: made.entry.project, key: made.key, timeKey: made.timeKey } };
}

/**
 * The projects of the registry with each one's stage and database: a row for each stage of each
 * entry, or only the `local` stage with `local: true`. A missing registry is an empty list. Makes
 * no Wrangler call.
 *
 * @param input - The registry file and the local switch.
 * @param io - The command, file and print seam.
 * @returns The rows, or the reason the registry cannot be read.
 */
export async function listProjects(
  input: ListProjectsInput,
  io: CliIo
): Promise<CliResult<ListedProject[]>> {
  const registry = await readRegistry(io, input.registry);
  if (typeof registry === "string") return { ok: false, error: registry };
  const shown = (stage: string): boolean => input.local !== true || stage === "local";
  const rows = registry.projects.flatMap(({ name, project, database, stages }) =>
    stages.filter(stage => shown(stage)).map(stage => ({ name, project, stage, database }))
  );
  return { ok: true, value: rows };
}

/**
 * The step that runs one statement on the stage's shared database: remote, or the local D1 of
 * `wrangler dev`.
 *
 * @param io - The seam.
 * @param what - What the step does.
 * @param place - The shared database, the stage and the local switch.
 * @param sql - The statement.
 * @returns The step.
 */
function sharedStep(io: CliIo, what: string, place: Place, sql: string): Step {
  const where =
    place.local === true
      ? [place.shared, "--local"]
      : [stageName(place.shared, place.stage), "--remote"];
  return wrangler(io, what, ["d1", "execute", ...where, "--command", sql]);
}

/**
 * Whether a database may still exist: `false` only when `wrangler d1 list --json` ran, printed a
 * list and no database of it has the name. A list that fails or is not a list proves nothing.
 *
 * @param io - The seam.
 * @param name - The database name.
 * @returns False when the database is known to be gone.
 */
async function mayExist(io: CliIo, name: string): Promise<boolean> {
  const listed = await io.run("wrangler", ["d1", "list", "--json"]);
  if (listed.code !== 0) return true;
  let parsed: unknown;
  try {
    parsed = JSON.parse(listed.stdout);
  } catch {
    return true;
  }
  if (!Array.isArray(parsed)) return true;
  return parsed.some(item => !isRecord(item) || item.name === name);
}

/**
 * The step that deletes a game database. A repeat of a delete that already took the database is
 * not a failure: when `d1 delete` fails and the account's list no longer has the database, the step
 * is done.
 *
 * @param io - The seam.
 * @param database - The database name in the stage.
 * @returns The step.
 */
function databaseStep(io: CliIo, database: string): Step {
  return {
    what: "delete the game database",
    run: async () => {
      const { code } = await io.run("wrangler", ["d1", "delete", database, "-y"]);
      if (code === 0) return "";
      return (await mayExist(io, database)) ? `exit ${code}` : "";
    }
  };
}

/**
 * The steps of a delete, in order: the `projects`, `schemas` and `budget_days` rows of the shared
 * database, the game database (no Cloudflare call when local), and the registry without the stage.
 * The `audit` rows stay: they are the record that the delete happened.
 *
 * @param io - The seam.
 * @param input - The project to delete.
 * @param registry - The registry as read.
 * @param entry - The project's entry.
 * @returns The steps.
 */
function deleteSteps(
  io: CliIo,
  input: DeleteProjectInput,
  registry: Registry,
  entry: RegistryEntry
): Step[] {
  const local = input.local === true;
  const rows = (table: string, what: string): Step =>
    sharedStep(io, what, input, `DELETE FROM ${table} WHERE project = ${sqlText(entry.project)}`);
  const database = stageName(entry.d1.name, input.stage);
  return [
    rows("projects", "delete the projects row"),
    rows("schemas", "delete the schemas rows"),
    rows("budget_days", "delete the budget days rows"),
    ...(local ? [] : [databaseStep(io, database)]),
    removeStep(io, input.registry, registry, entry, local ? "local" : input.stage)
  ];
}

/**
 * Deletes a game's data in one stage: its `projects`, `schemas` and `budget_days` rows, its D1
 * database and its registry stage (the entry too when no stage is left). The `audit` rows stay as
 * the record of the delete, and pruning by `auditDays` no longer reaches them once the `projects`
 * row is gone. Refuses unless `confirm` equals the name and the registry has the name for the
 * stage. A failed step stops the rest and says what was done; a repeat finishes what a failed run
 * left (a database already deleted is not a failure). With `local: true` it makes no Cloudflare
 * call: the rows of the local D1 only. Source maps in the bucket and the Worker secrets are not
 * touched. A stage that `stageProblem` refuses is refused first, also with `local`.
 *
 * @param input - The project to delete and its confirmation.
 * @param io - The command, file and print seam.
 * @returns The name and the stage, or the reason nothing (more) was deleted.
 */
export async function deleteProject(
  input: DeleteProjectInput,
  io: CliIo
): Promise<CliResult<{ name: string; stage: string }>> {
  // Refuse a bad stage, and then no name confirmed, before anything is read.
  const problem = stageProblem(input.stage);
  if (problem !== undefined) return { ok: false, error: problem };
  if (input.confirm !== input.name) {
    return { ok: false, error: `confirm must equal "${input.name}"; nothing was deleted` };
  }

  // Find the project in the registry for the stage; delete only what the registry knows.
  const place = input.local === true ? "local" : input.stage;
  const registry = await readRegistry(io, input.registry);
  if (typeof registry === "string") return { ok: false, error: registry };
  const entry = registry.projects.find(
    known => known.name === input.name && known.stages.includes(place)
  );
  if (!entry) return { ok: false, error: `${input.name} is not in ${place}` };

  // Run the deletes in order, the registry last, then say what went.
  const failed = await runSteps(deleteSteps(io, input, registry, entry));
  if (failed !== undefined) return { ok: false, error: failed };
  io.print(`deleted ${input.name} from ${place}`);
  return { ok: true, value: { name: input.name, stage: input.stage } };
}

/**
 * The statement that stores one schema version: the same upsert as the server's
 * `projects.registerSchema`, with the values written in (a Wrangler command takes no parameters).
 *
 * @param project - The project id.
 * @param schema - The schema, already without problems.
 * @returns The SQL.
 */
function schemaRowSql(project: string, schema: Schema): string {
  const data = sqlText(JSON.stringify(schemaData(schema)));
  const values = `${sqlText(project)}, ${sqlText(schema.version)}, ${data}, ${Date.now()}`;
  return `INSERT INTO schemas (project, schema, data, registered_at) VALUES (${values}) ON CONFLICT (project, schema) DO UPDATE SET data = excluded.data, registered_at = excluded.registered_at WHERE schemas.data <> excluded.data`;
}

/**
 * Stores a schema version for a project: one `INSERT … ON CONFLICT` of the `schemas` row from
 * `schemaData`, on the stage's shared database. Refuses a stage that `stageProblem` refuses, a
 * project the registry does not have for the stage and a schema with problems, which it lists.
 *
 * @param input - The project and the schema.
 * @param io - The command, file and print seam.
 * @returns The stored version, or the reason nothing was stored.
 */
export async function registerSchema(
  input: RegisterSchemaInput,
  io: CliIo
): Promise<CliResult<{ version: string }>> {
  // Refuse a bad stage before anything is read, then a project the registry lacks for the stage.
  const problem = stageProblem(input.stage);
  if (problem !== undefined) return { ok: false, error: problem };
  const place = input.local === true ? "local" : input.stage;
  const registry = await readRegistry(io, input.registry);
  if (typeof registry === "string") return { ok: false, error: registry };
  const known = registry.projects.some(
    entry => entry.project === input.project && entry.stages.includes(place)
  );
  if (!known) return { ok: false, error: `${input.project} is not in ${place}` };

  // Refuse a schema with problems, and list them.
  const problems = schemaProblems(input.schema);
  if (problems.length > 0) {
    return {
      ok: false,
      error: `the schema has ${problems.length} problem(s): ${problems.join("; ")}`
    };
  }

  // Store the version on the stage's shared database, then say so.
  const sql = schemaRowSql(input.project, input.schema);
  const failed = await runSteps([sharedStep(io, "store the schema", input, sql)]);
  if (failed !== undefined) return { ok: false, error: failed };
  io.print(`schema ${input.schema.version} stored for ${input.project}`);
  return { ok: true, value: { version: input.schema.version } };
}

/**
 * Sets the app identifiers of an existing project: one `UPDATE projects SET apps = <json> WHERE
 * project = <id>` on the stage's shared database, the id taken from the registry entry the name
 * has for the stage. The project id, its keys and the registry file stay as they are (the registry
 * holds no apps). Refuses, before anything runs, a stage that `stageProblem` refuses, a list that
 * is not 1 to 4 valid distinct app ids (the rule of `createProject`) and a name the registry does
 * not have for the stage. A statement that changes no row (no such row in the database) is not
 * detected: Wrangler's output is not read. A running server keeps the old list for at most 60
 * seconds. With `local: true` it runs on the local D1 of `wrangler dev`.
 *
 * @param input - The project, its stage and the new list of app ids.
 * @param io - The command, file and print seam.
 * @returns The project id and the stored list, or the reason nothing was stored.
 * @example
 * const result = await setProjectApps(
 *   { name: "memory-missing", stage: "production", registry: "analytics.projects.json",
 *     shared: "console", apps: ["studio.kitto.memorymissing", "studio.kitto.memorymissing.debug"] },
 *   io
 * );
 * // { ok: true, value: { project: "mm7k2", apps: ["studio.kitto.memorymissing", …] } }
 */
export async function setProjectApps(
  input: SetProjectAppsInput,
  io: CliIo
): Promise<CliResult<{ project: string; apps: string[] }>> {
  // Refuse a bad stage and a bad list of apps before anything is read or run.
  const refusal = stageProblem(input.stage) ?? appsRefusal(input.apps);
  if (refusal !== undefined) return { ok: false, error: refusal };

  // Find the project in the registry for the stage; its id is the row to change.
  const place = input.local === true ? "local" : input.stage;
  const registry = await readRegistry(io, input.registry);
  if (typeof registry === "string") return { ok: false, error: registry };
  const entry = registry.projects.find(
    known => known.name === input.name && known.stages.includes(place)
  );
  if (!entry) return { ok: false, error: `${input.name} is not in ${place}` };

  // One statement on the stage's shared database, then say so.
  const sql = `UPDATE projects SET apps = ${sqlText(JSON.stringify(input.apps))} WHERE project = ${sqlText(entry.project)}`;
  const failed = await runSteps([sharedStep(io, "set the apps", input, sql)]);
  if (failed !== undefined) return { ok: false, error: failed };
  io.print(`apps of ${input.name} in ${place}: ${input.apps.join(", ")}`);
  return { ok: true, value: { project: entry.project, apps: [...input.apps] } };
}
