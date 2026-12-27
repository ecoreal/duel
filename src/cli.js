import { play, agentView, maxTurnsFor, DEFAULT_GAME, GAMES } from './engine.js';
import { askAgent, agentName } from './agent.js';
import { saveReplay, loadReplay, verifyReplay } from './replay.js';
import { runLadder } from './elo.js';
import { renderFrame, vis, dim } from './render.js';
import { watch } from './tui.js';
import { readFileSync, writeFileSync } from 'node:fs';

const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const COMPARE_FLAG_KEYS = new Set([
  'agents', 'checks', 'setup', 'strictSetup', 'task', 'taskFile', 'config', 'repo', 'base',
  'agentTimeout', 'stepTimeout', 'includeLogs', 'out', 'dryRun',
]);
const HELP = `⚔ duel ${VERSION} — compare coding agents and play deterministic terminal games

usage:
  duel --version                     print the installed version
  duel --help                        show this help
  duel init                          create a compare task and manifest in the current Git repository
  duel compare (--task TEXT | --task-file FILE | --config FILE) --agent NAME=COMMAND --agent NAME=COMMAND
                [--check COMMAND] [--setup COMMAND] [--repo DIR] [--base REF] [--out report.html]
                [--strict-setup | --no-strict-setup] [--agent-timeout MS] [--step-timeout MS]
                [--include-logs | --no-logs] [--dry-run]
                                      compare coding agents on the same repository task
  duel run <agentA> <agentB> [--seed N] [--game clash/2|rope/1] [--timeout MS] [--json]
                              [--pickban] each side bans one move before the match
  duel verify <replay.json>          verify the recorded moves, log, and result
  duel watch <replay.json>            spectate with playback controls
  duel frame <replay.json> [turn]     render one frame to stdout (--plain)
  duel eval <A> <B> [--games 50]      statistical matchup report (sides swapped)
  duel season <agent...>              weekly ladder — same seeds for everyone
  duel tournament <agent...>          single-elimination bracket (--seed, --best)
  duel stream <replay>                stream a recording live (--delay ms)
  duel stream <agentA> <agentB>       spectate a live match as the agents play
                                      [--pickban] draft before the first blow
  duel gif <replay> [--out f.gif]     the whole match as an animated GIF
                                      [--no-diff] full frames instead of deltas
  duel film <replay> [--every 3]      arena storyboard frames (paste-ready)
  duel rules [game]                   print the rulesets
  duel ladder <agent...>              round-robin, ELO table -> ladder.json
  duel adopt <gist-url|http-url|file> import + verify a replay; fight its ghost
  duel bots                           where the sample bots live

an agent is any executable: it reads the match state as JSON on stdin
and prints {"move":"<one of view.moves>"} on stdout.
for compare, {task}, {task_file}, and {repo} expand inside each agent command;
at least one --check is required without --config. CLI options override config values.
--strict-setup stops before either agent runs if a setup step fails on either side.
--no-strict-setup continues after setup failures and records them in the report (default).
--include-logs stores the first 16 KiB per output stream per process; --no-logs disables it.
--dry-run validates the inputs and previews report paths without running setup, agent, or check commands.
Worktrees isolate files, not permissions.
built-in opponents: builtin:random  builtin:greedy  builtin:rope-greedy`;

function parseFlags(argv) {
  const flags = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--agent') (flags.agents ??= []).push(argv[++i]);
    else if (a === '--check') (flags.checks ??= []).push(argv[++i]);
    else if (a === '--setup') (flags.setup ??= []).push(argv[++i]);
    else if (a === '--strict-setup') flags.strictSetup = true;
    else if (a === '--no-strict-setup') flags.strictSetup = false;
    else if (a === '--task') flags.task = argv[++i];
    else if (a === '--task-file') flags.taskFile = argv[++i];
    else if (a === '--config') flags.config = argv[++i];
    else if (a === '--repo') flags.repo = argv[++i];
    else if (a === '--base') flags.base = argv[++i];
    else if (a === '--agent-timeout') flags.agentTimeout = Number(argv[++i]);
    else if (a === '--step-timeout') flags.stepTimeout = Number(argv[++i]);
    else if (a === '--include-logs') flags.includeLogs = true;
    else if (a === '--no-logs') flags.includeLogs = false;
    else if (a === '--dry-run') flags.dryRun = true;
    else if (a === '--seed') flags.seed = Number(argv[++i]);
    else if (a === '--game') flags.game = argv[++i];
    else if (a === '--best') flags.best = Math.max(1, Number(argv[++i]) || 1);
    else if (a === '--games') flags.games = Number(argv[++i]);
    else if (a === '--week') flags.week = Number(argv[++i]);
    else if (a === '--every') flags.every = Number(argv[++i]);
    else if (a === '--delay') flags.delay = Number(argv[++i]);
    else if (a === '--frames') flags.frames = Number(argv[++i]);
    else if (a === '--cols') flags.cols = Number(argv[++i]);
    else if (a === '--rows') flags.rows = Number(argv[++i]);
    else if (a === '--scale') flags.scale = Number(argv[++i]);
    else if (a === '--pickban') flags.pickban = true;
    else if (a === '--no-diff') flags.diff = false;
    else if (a === '--diff') flags.diff = true;
    else if (a === '--height') flags.height = Number(argv[++i]);
    else if (a === '--out') flags.out = argv[++i];
    else if (a === '--timeout') flags.timeout = Number(argv[++i]);
    else if (a === '--json') flags.json = true;
    else if (a === '--plain') flags.plain = true;
    else if (a === '--width') flags.width = Number(argv[++i]);
    else if (a === '-h' || a === '--help') flags.help = true;
    else flags._.push(a);
  }
  return flags;
}

// Drives the engine turn by turn, asking each agent for its move.
// Exported for tests: the real end-to-end path (per-game turn limit included).
export async function runMatch(cmdA, cmdB, { seed, timeout, game = DEFAULT_GAME, bans = [] }) {
  const movesA = [], movesB = [];
  const fails = { a: 0, b: 0 };
  const maxT = maxTurnsFor(game);
  for (let t = 0; t < maxT; t++) {
    let sim = play(seed, movesA, movesB, game, bans);
    if (sim.result.stop !== 'moves') break; // already decided
    const [ra, rb] = await Promise.all([
      askAgent(cmdA, agentView(sim.log, 0, t + 1, game, bans), timeout),
      askAgent(cmdB, agentView(sim.log, 1, t + 1, game, bans), timeout),
    ]);
    if (!ra.ok) fails.a++;
    if (!rb.ok) fails.b++;
    movesA.push(ra.move); movesB.push(rb.move);
  }
  return { seed, movesA, movesB, fails, game };
}

// per-game score line: clash shows HP, rope shows where the knot leans
const scoreOf = (game, result) => GAMES[game]?.rope
  ? `knot ${result.knot > 0 ? '+' : ''}${result.knot}`
  : `hp ${result.hp[0]}:${result.hp[1]}`;

export async function main(argv) {
  if (argv[0] === '--version' || argv[0] === '-V') { console.log(`duel ${VERSION}`); return; }
  if (argv[0] === '--help' || argv[0] === '-h') { console.log(HELP); return; }
  const [cmd, ...rest] = argv;
  const flags = parseFlags(rest);
  if (!cmd || flags.help) { console.log(HELP); process.exitCode = cmd ? 0 : 1; return; }

  if (cmd === 'compare') {
    if (flags._.length) throw new Error(`unexpected compare argument${flags._.length === 1 ? '' : 's'}: ${flags._.join(' ')}`);
    const unsupported = Object.keys(flags).filter(key => key !== '_' && !COMPARE_FLAG_KEYS.has(key));
    if (unsupported.length) {
      const options = unsupported.map(key => `--${key.replace(/[A-Z]/g, char => `-${char.toLowerCase()}`)}`);
      throw new Error(`unsupported compare option${options.length === 1 ? '' : 's'}: ${options.join(', ')}`);
    }
    const { compareAgents, loadCompareConfig } = await import('./compare.js');
    const config = flags.config ? loadCompareConfig(flags.config) : {};
    const taskOptions = flags.task != null || flags.taskFile != null
      ? { task: flags.task, taskFile: flags.taskFile }
      : { task: config.task, taskFile: config.taskFile };
    const result = await compareAgents({
      ...config,
      repo: flags.repo ?? config.repo,
      base: flags.base ?? config.base,
      ...taskOptions,
      agents: flags.agents || [],
      setup: flags.setup?.length ? flags.setup : config.setup || [],
      strictSetup: flags.strictSetup ?? config.strictSetup ?? false,
      checks: flags.checks?.length ? flags.checks : config.checks || [],
      out: flags.out ?? config.out,
      agentTimeout: flags.agentTimeout ?? config.agentTimeout,
      stepTimeout: flags.stepTimeout ?? config.stepTimeout,
      includeLogs: flags.includeLogs ?? config.includeLogs ?? false,
      dryRun: flags.dryRun ?? false,
    });
    if (flags.dryRun) {
      const { plan, htmlPath, jsonPath } = result;
      console.log(`⚔ compare dry run · ${plan.repoPath} · ${plan.baseCommit.slice(0, 12)}`);
      console.log(`  agents: ${plan.agents.map(agent => agent.name).join(' · ')}`);
      console.log(`  setup steps per agent: ${plan.setupCommands.length} · checks per agent: ${plan.checkCommands.length}`);
      console.log(`  setup policy: ${plan.strictSetup ? 'strict (both sides must pass)' : 'continue on failure'}`);
      console.log(`  logs: ${plan.includeLogs ? 'included by request' : 'disabled'}`);
      for (const warning of plan.warnings) console.log(`  note: ${warning}`);
      console.log(`  reports would be written to: ${htmlPath} · ${jsonPath}`);
      console.log('  dry run complete; no worktrees were created and setup, agent, and check commands were not run.');
      return;
    }
    const { report, htmlPath, jsonPath } = result;
    const checkCount = report.checkCommands.length;
    console.log(`⚔ compare · ${report.repo} · ${report.base.commit.slice(0, 12)}`);
    for (const agent of report.agents) {
      const passedChecks = agent.checks.filter(check => check.exitCode === 0 && !check.timedOut && !check.error).length;
      const setupState = agent.setup.length && agent.setup.some(step => step.exitCode !== 0 || step.timedOut || step.error) ? ' · setup failed' : '';
      const agentState = agent.timedOut ? 'agent timed out' : agent.signal ? `agent signal ${agent.signal}` : `agent exit ${agent.exitCode ?? 'error'}`;
      console.log(`  ${agent.passed ? '✓' : '✗'} ${agent.name} · ${agentState}${setupState} · ${passedChecks}/${checkCount} checks · ${(agent.durationMs / 1000).toFixed(1)}s total`);
    }
    console.log(`   ${report.conclusion}`);
    console.log(`💾 report → ${htmlPath} · ${jsonPath}`);
    if (!report.agents.some(agent => agent.passed)) process.exitCode = 1;
    return;
  }

  if (cmd === 'init') {
    if (flags._.length) throw new Error(`unexpected init argument${flags._.length === 1 ? '' : 's'}: ${flags._.join(' ')}`);
    const unsupported = Object.keys(flags).filter(key => key !== '_');
    if (unsupported.length) {
      const options = unsupported.map(key => `--${key.replace(/[A-Z]/g, char => `-${char.toLowerCase()}`)}`);
      throw new Error(`unsupported init option${options.length === 1 ? '' : 's'}: ${options.join(', ')}`);
    }
    const { initializeCompareTask } = await import('./init.js');
    const { repoRoot, files } = initializeCompareTask();
    console.log(`created compare starter in ${repoRoot}`);
    for (const file of files) console.log(`  ${file}`);
    console.log('edit the task and checks, then run:');
    console.log("  duel compare --config .duel/tasks/compare.json --agent 'first=COMMAND' --agent 'second=COMMAND'");
    return;
  }

  if (cmd === 'bots') {
    console.log(`sample bots ship with the repo:
  bots/random.sh    — 4 lines of bash
  bots/greedy.mjs   — a deterministic strategy in plain JS
  bots/llm.mjs      — an LLM fighter (needs an API key, use --timeout 8000)
try: duel run bots/greedy.mjs builtin:random --seed 7`);
    return;
  }

  if (cmd === 'adopt') {
    const [input] = flags._;
    if (!input) { console.error('duel adopt: need a gist URL, raw URL, or local file'); process.exitCode = 1; return; }
    const name = input.split('/').pop().replace(/\.(json|txt)$/i, '') || 'replay';
    const out = flags.out || `adopted-${name.replace(/[^a-z0-9-]/gi, '')}.json`;
    try {
      const { adopt } = await import('./adopt.js');
      const replay = await adopt(input, out);
      const { result, players } = replay;
      console.log(`✅ adopted ${players?.map(p => p.name).join(' vs ')} (seed ${replay.seed}, ${result.turns} turns, ${replay.game || 'clash/1'}) → ${out}`);
      console.log(`   spectate: duel watch ${out}`);
      console.log(`   fight its ghost: duel run ghost:${out}:0 builtin:greedy`);
    } catch (e) {
      console.error(`adopt failed: ${e.message}`);
      process.exitCode = 1;
    }
    return;
  }

  if (cmd === 'run') {
    const [a, b] = flags._;
    if (!a || !b) { console.error('duel run: need two agents\n' + HELP); process.exitCode = 1; return; }
    const seed = flags.seed ?? (Date.now() & 0x7fffffff);
    const timeout = flags.timeout ?? 1500;
    const game = flags.game || DEFAULT_GAME;
    const best = flags.best ?? 1;
    if (best > 1) {
      // series: sides swap every game, seeds advance — variance can't hide
      const [nameA, nameB] = [agentName(a), agentName(b)];
      let ca = 0, cb = 0, cd = 0;
      const prefix = flags.out ? flags.out.replace(/\.json$/, '') : `duel-${seed}`;
      const { runDraft } = flags.pickban ? await import('./draft.js') : {};
      for (let g = 0; g < best; g++) {
        const swap = g % 2 === 1;
        const A = swap ? b : a, B = swap ? a : b;
        const s = seed + g;
        let bans = [];
        if (flags.pickban) {
          const d = await runDraft({ cmdA: A, cmdB: B, seed: s, game, timeout });
          bans = d.bans;
          console.log(dim(`  draft: ${d.picks.map(p => `${agentName(p.side === 0 ? A : B)} bans ${p.ban}`).join(' · ')}`));
        }
        const { movesA, movesB } = await runMatch(A, B, { seed: s, timeout, game, bans });
        const r = play(s, movesA, movesB, game, bans).result;
        const winnerCorner = r.winner === 'a' ? (swap ? 'b' : 'a') : r.winner === 'b' ? (swap ? 'a' : 'b') : 'd';
        if (winnerCorner === 'a') ca++; else if (winnerCorner === 'b') cb++; else cd++;
        saveReplay(`${prefix}-g${g + 1}.json`, { seed: s, players: [{ name: agentName(A) }, { name: agentName(B) }], movesA, movesB, game, bans });
        const wn = winnerCorner === 'a' ? nameA : winnerCorner === 'b' ? nameB : 'draw';
        console.log(dim(`  game ${g + 1}: ${wn} (${scoreOf(game, r)}) → ${prefix}-g${g + 1}.json`));
      }
      console.log(`⚔ best-of-${best}: ${nameA} ${ca} — ${cb} ${nameB}${cd ? ` (${cd} draw)` : ''}`);
      console.log(`   ${ca === cb ? 'series drawn' : ca > cb ? `${nameA} takes the series` : `${nameB} takes the series`}`);
      return;
    }
    const players = [{ name: agentName(a) }, { name: agentName(b) }];
    let bans = [];
    if (flags.pickban) {
      const { runDraft, draftLine } = await import('./draft.js');
      const d = await runDraft({ cmdA: a, cmdB: b, seed, game, timeout });
      bans = d.bans;
      console.log(draftLine(d.picks, players.map(p => p.name), d.first));
    }
    const { movesA, movesB, fails } = await runMatch(a, b, { seed, timeout, game, bans });
    const out = flags.out || `duel-${seed}.json`;
    const replay = saveReplay(out, { seed, players, movesA, movesB, game, bans });
    if (!verifyReplay(replay)) console.error('warning: replay failed integrity check');
    if (flags.json) { console.log(JSON.stringify({ ...replay, log: undefined })); return; }
    const { result } = replay;
    const verdict = result.winner === 'draw' ? 'draw' : `${(result.winner === 'a' ? players[0] : players[1]).name} wins`;
    console.log(`⚔ ${players[0].name} vs ${players[1].name} · seed ${seed} · ${result.turns} turns`);
    console.log(`   ${verdict} — ${scoreOf(game, result)}${result.stop === 'maxturns' ? ' (turn limit)' : ''}`);
    const hesitations = Object.entries(fails).filter(([, n]) => n > 0).map(([side, n]) => `${(side === 'a' ? players[0] : players[1]).name}: ${n} jab${n === 1 ? '' : 's'} (invalid/late move)`);
    if (hesitations.length) console.log(`   ⚠ ${hesitations.join(' · ')}`);
    console.log(`💾 replay → ${out}   spectate: duel watch ${out}`);
    return;
  }

  if (cmd === 'watch') {
    const [file] = flags._;
    if (!file) { console.error('duel watch: need a replay file'); process.exitCode = 1; return; }
    await watch(loadReplay(file), renderFrame);
    return;
  }

  if (cmd === 'verify') {
    const [file] = flags._;
    if (!file) { console.error('duel verify: need a replay file'); process.exitCode = 1; return; }
    let replay;
    try { replay = loadReplay(file); }
    catch { console.error(`duel verify: cannot read ${file}`); process.exitCode = 1; return; }
    if (!replay.result || !verifyReplay(replay)) {
      console.error(`❌ replay failed integrity check: ${file}`);
      process.exitCode = 1;
      return;
    }
    console.log(`✅ replay verified · ${replay.game || DEFAULT_GAME} · seed ${replay.seed} · ${replay.result?.turns ?? replay.log.length} turns`);
    return;
  }

  if (cmd === 'tournament') {
    const cmds = flags._;
    if (cmds.length < 2) { console.error('duel tournament: need at least two agents'); process.exitCode = 1; return; }
    const { runTournament, renderBracket } = await import('./tournament.js');
    const seed = flags.seed ?? (Date.now() & 0x7fffffff);
    const timeout = flags.timeout ?? 1500;
    const game = flags.game || DEFAULT_GAME;
    const agents = cmds.map(c => ({ name: agentName(c), cmd: c }));
    const seen = new Map();
    for (const a of agents) {
      const n = seen.get(a.name) ?? 0;
      seen.set(a.name, n + 1);
      if (n > 0) a.name = `${a.name}#${n + 1}`;
    }
    const best = flags.best ?? 1;
    const { runDraft } = flags.pickban ? await import('./draft.js') : {};
    console.log(`🥇 bracket · seed ${seed} · ${game}${best > 1 ? ` · best-of-${best}` : ''}${flags.pickban ? ' · with draft' : ''}`);
    const t = await runTournament(agents, async (A, B, matchIndex) => {
      // best-of with side rotation, then sudden death until someone leads
      let ca = 0, cb = 0, g = 0, lastSeed = null, lastMoves = null;
      const need = best;
      while (ca === cb || g < need) {
        if (g >= need && ca !== cb) break;
        const swap = (g + matchIndex) % 2 === 1;
        const AG = swap ? B : A, BG = swap ? A : B;
        const s = seed + matchIndex * 100 + g;
        let bans = [];
        if (flags.pickban) bans = (await runDraft({ cmdA: AG.cmd, cmdB: BG.cmd, seed: s, game, timeout })).bans;
        const { movesA, movesB } = await runMatch(AG.cmd, BG.cmd, { seed: s, timeout, game, bans });
        const r = play(s, movesA, movesB, game, bans).result;
        lastSeed = s;
        lastMoves = swap ? [movesB, movesA] : [movesA, movesB]; // canonical corner order
        const corner = r.winner === 'a' ? (swap ? 'b' : 'a') : r.winner === 'b' ? (swap ? 'a' : 'b') : 'd';
        if (corner === 'a') ca++; else if (corner === 'b') cb++;
        g++;
        if (g > need + 8) break; // paranoia valve
      }
      return { winnerName: ca > cb ? A.name : B.name, seed: lastSeed, moves: { a: lastMoves[0], b: lastMoves[1] } };
    }, seed);
    console.log(renderBracket(t));
    const outFile = flags.out || 'tournament.json';
    writeFileSync(outFile, JSON.stringify({ seed, game, best, champion: t.champion.name, rounds: t.rounds }, null, 2));
    console.log(`💾 ${outFile}`);
    return;
  }

  if (cmd === 'rules') {
    const { GAMES } = await import('./engine.js');
    const which = flags._[0];
    for (const [id, r] of Object.entries(GAMES)) {
      if (which && which !== id) continue;
      console.log(`${id} — ${r.blurb.join('\n        ')}`);
    }
    return;
  }

  if (cmd === 'season') {
    const cmds = flags._;
    if (cmds.length < 2) { console.error('duel season: need at least two agents — same seeds for everyone this week'); process.exitCode = 1; return; }
    const { runSeason, seasonSeed } = await import('./season.mjs');
    const agents = cmds.map(c => ({ name: agentName(c), cmd: c }));
    const seen = new Map();
    for (const a of agents) {
      const n = seen.get(a.name) ?? 0;
      seen.set(a.name, n + 1);
      if (n > 0) a.name = `${a.name}#${n + 1}`;
    }
    const timeout = flags.timeout ?? 1500;
    const game = flags.game || DEFAULT_GAME;
    const week = flags.week ? Number(flags.week) : seasonSeed();
    const { runDraft } = flags.pickban ? await import('./draft.js') : {};
    const { table, matches, weekSeed } = await runSeason(agents, async (A, B, i) => {
      const seed = week * 1000 + i;
      let bans = [];
      if (flags.pickban) bans = (await runDraft({ cmdA: A.cmd, cmdB: B.cmd, seed, game, timeout })).bans;
      const { movesA, movesB } = await runMatch(A.cmd, B.cmd, { seed, timeout, game, bans });
      const { result } = play(seed, movesA, movesB, game, bans);
      return { winner: result.winner, turns: result.turns, seed };
    }, week);
    const outFile = flags.out || 'season.json';
    writeFileSync(outFile, JSON.stringify({ week: weekSeed, updated: new Date().toISOString(), table, matches }, null, 2));
    console.log(`🏆 season ${weekSeed} — seeds ${weekSeed * 1000}+ (same for everyone this week)`);
    console.log('rank agent               elo    w  l  d');
    table.forEach((r, i) => console.log(`${String(i + 1).padStart(4)} ${r.name.padEnd(20)} ${String(r.rating).padStart(6)}  ${String(r.w).padStart(2)} ${String(r.l).padStart(2)} ${String(r.d).padStart(2)}`));
    console.log('\n💾 season.json · post it with #duel-season');
    return;
  }

  if (cmd === 'eval') {
    const [a, b] = flags._;
    if (!a || !b) { console.error('duel eval: need two agents — duel eval A B [--games 50] [--seed 100]'); process.exitCode = 1; return; }
    const games = Math.max(2, flags.games ?? 50);
    const seedBase = flags.seed ?? 100;
    const timeout = flags.timeout ?? 1500;
    const game = flags.game || DEFAULT_GAME;
    const [nameA, nameB] = [agentName(a), agentName(b)];
    let wa = 0, wb = 0, dr = 0, turns = 0, jabs = 0;
    const { runDraft } = flags.pickban ? await import('./draft.js') : {};
    for (let g = 0; g < games; g++) {
      const swap = g % 2 === 1;
      const A = swap ? b : a, B = swap ? a : b;
      const seed = seedBase + Math.floor(g / 2);
      let bans = [];
      if (flags.pickban) bans = (await runDraft({ cmdA: A, cmdB: B, seed, game, timeout })).bans;
      const { movesA, movesB, fails } = await runMatch(A, B, { seed, timeout, game, bans });
      const r = play(seed, movesA, movesB, game, bans).result;
      turns += r.turns;
      jabs += fails.a + fails.b;
      const corner = r.winner === 'a' ? (swap ? 'b' : 'a') : r.winner === 'b' ? (swap ? 'a' : 'b') : 'd';
      if (corner === 'a') wa++; else if (corner === 'b') wb++; else dr++;
    }
    const pct = n => (100 * n / games).toFixed(1).padStart(5) + '%';
    console.log(`⚔ eval · ${nameA} vs ${nameB} · ${games} games (sides swapped, seeds ${seedBase}+) · ${game}`);
    console.log(`   ${nameA.padEnd(20)} ${pct(wa)}   ${nameB.padEnd(20)} ${pct(wb)}${dr ? `   draws ${pct(dr)}` : ''}`);
    console.log(dim(`   avg ${(turns / games).toFixed(1)} turns/game · ${jabs} invalid/late moves`));
    return;
  }

  if (cmd === 'gif') {
    const [file] = flags._;
    if (!file) { console.error('duel gif: need a replay file — duel gif match.json [--out match.gif]'); process.exitCode = 1; return; }
    let replay;
    try { replay = loadReplay(file); }
    catch { console.error(`duel gif: cannot read ${file}`); process.exitCode = 1; return; }
    const { buildReplayFilm, writeFilm } = await import('./film.js');
    const film = buildReplayFilm({
      replay,
      cols: flags.cols || 80,
      rows: flags.rows || 24,
      frames: flags.frames || 40,
      delayCs: Math.max(1, Math.round((flags.delay ?? 180) / 10)), // --delay is ms everywhere in duel
      scale: flags.scale || 1,
      diff: flags.diff !== false,
    });
    const dest = flags.out || file.replace(/\.[^./\\]*$/, '') + '.gif';
    const r = writeFilm(dest, film);
    const mode = film.transparent != null ? 'delta' : 'full';
    console.log(`🎞 ${r.frames} frames · ${r.width}x${r.height} · ${(r.bytes / 1024).toFixed(1)} KB (${mode}) → ${r.path}`);
    return;
  }

  if (cmd === 'stream') {
    const { streamMatch, streamReplay } = await import('./stream.js');
    const busy = flags._;
    if (!busy.length) { console.error('duel stream: need a replay file or two agents'); process.exitCode = 1; return; }
    const delay = flags.delay ?? 250;
    const cols = flags.cols || 80;
    const rows = flags.rows || 24;
    // one argument that parses as a replay = playback; anything else = live match
    if (busy.length === 1) {
      let replay = null;
      try { replay = loadReplay(busy[0]); } catch { replay = null; }
      if (!replay || !replay.log) {
        console.error(`duel stream: ${busy[0]} is not a replay (need run|replay json, or two agents)`);
        process.exitCode = 1;
        return;
      }
      await streamReplay({ replay, delay, cols, rows });
      return;
    }
    const [a, b] = busy;
    const seed = flags.seed ?? (Date.now() & 0x7fffffff);
    const timeout = flags.timeout ?? 1500;
    const game = flags.game || DEFAULT_GAME;
    const players = [{ name: agentName(a) }, { name: agentName(b) }];
    const out = flags.out || `duel-${seed}-live.json`;
    let bans = [];
    if (flags.pickban) {
      const { runDraft, draftLine } = await import('./draft.js');
      const d = await runDraft({ cmdA: a, cmdB: b, seed, game, timeout });
      bans = d.bans;
      console.log(draftLine(d.picks, players.map(p => p.name), d.first));
    }
    const { replay, fails } = await streamMatch({
      cmdA: a, cmdB: b, seed, timeout, game, bans, players,
      delay, every: flags.every ?? 0, cols, rows,
    });
    if (!verifyReplay(replay)) console.error('warning: replay failed integrity check');
    saveReplay(out, { seed, players, movesA: replay.moves.map(m => m[0]), movesB: replay.moves.map(m => m[1]), game, bans });
    const bad = Object.entries(fails).filter(([, n]) => n > 0);
    if (bad.length) console.error(`⚠ ${bad.map(([side, n]) => `${players[side === 'a' ? 0 : 1].name}: ${n} jab${n === 1 ? '' : 's'}`).join(' · ')}`);
    console.log(`💾 replay → ${out}   re-live it: duel stream ${out}`);
    return;
  }

  if (cmd === 'film') {
    const [file] = flags._;
    if (!file) { console.error('duel film: need a replay file'); process.exitCode = 1; return; }
    const every = Math.max(1, flags.every ?? 3);
    const replay = loadReplay(file);
    const total = replay.result.turns;
    const stops = [];
    for (let t = every; t <= total; t += every) stops.push(t);
    if (stops[stops.length - 1] !== total) stops.push(total);
    // highlight turns: biggest single hit + the final turn (rope logs have no dmg)
    let biggest = { turn: 1, dmg: 0 };
    for (const t of replay.log) for (const d of (t.dmg ?? [])) if (d > biggest.dmg) biggest = { turn: t.turn, dmg: d };
    console.log(dim(`⚔ duel film · ${file} · ${stops.length} frames (every ${every} turns)`));
    for (const turn of stops) {
      const tag = turn === biggest.turn ? `  ← biggest hit (${biggest.dmg})` : turn === total ? '  ← final' : '';
      console.log(dim(`\n── turn ${turn}/${total}${tag} ${'─'.repeat(30)}`));
      console.log(renderFrame({ replay, turn, w: flags.width || 72, h: flags.height || 14 }).map(l => (flags.plain ? vis(l) : l)).join('\n'));
    }
    return;
  }

  if (cmd === 'story') {
    const [file] = flags._;
    if (!file) { console.error('duel story: need a replay file'); process.exitCode = 1; return; }
    const { renderStory } = await import('./render.js');
    console.log(renderStory(loadReplay(file)));
    return;
  }

  if (cmd === 'frame') {
    const [file, turnArg] = flags._;
    if (!file) { console.error('duel frame: need a replay file'); process.exitCode = 1; return; }
    const replay = loadReplay(file);
    const turn = turnArg != null ? Math.max(0, Math.min(replay.result.turns, Number(turnArg))) : replay.result.turns;
    const lines = renderFrame({ replay, turn, w: flags.width || 80, h: flags.height || 24 });
    console.log(lines.map(l => (flags.plain ? vis(l) : l)).join('\n'));
    return;
  }

  if (cmd === 'ladder') {
    const cmds = flags._;
    if (cmds.length < 2) { console.error('duel ladder: need at least two agents'); process.exitCode = 1; return; }
    const agents = cmds.map(c => ({ name: agentName(c), cmd: c }));
    // same-name agents would merge in the ratings map — disambiguate
    const seen = new Map();
    for (const a of agents) {
      const n = seen.get(a.name) ?? 0;
      seen.set(a.name, n + 1);
      if (n > 0) a.name = `${a.name}#${n + 1}`;
    }
    const seedBase = flags.seed ?? 1000;
    const timeout = flags.timeout ?? 1500;
    const game = flags.game || DEFAULT_GAME;
    let matchCount = 0;
    const { runDraft } = flags.pickban ? await import('./draft.js') : {};
    const { table, matches } = await runLadder(agents, async (A, B) => {
      const seed = seedBase + matchCount++;
      let bans = [];
      if (flags.pickban) bans = (await runDraft({ cmdA: A.cmd, cmdB: B.cmd, seed, game, timeout })).bans;
      const { movesA, movesB } = await runMatch(A.cmd, B.cmd, { seed, timeout, game, bans });
      const { result } = play(seed, movesA, movesB, game, bans);
      return { winner: result.winner, turns: result.turns, seed };
    });
    writeFileSync('ladder.json', JSON.stringify({ updated: new Date().toISOString(), table, matches }, null, 2));
    console.log('rank agent               elo    w  l  d');
    table.forEach((r, i) => console.log(`${String(i + 1).padStart(4)} ${r.name.padEnd(20)} ${String(r.rating).padStart(6)}  ${String(r.w).padStart(2)} ${String(r.l).padStart(2)} ${String(r.d).padStart(2)}`));
    console.log('\n💾 ladder → ladder.json');
    return;
  }

  console.log(HELP);
  process.exitCode = 1;
}
