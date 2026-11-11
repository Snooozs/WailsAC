#!/usr/bin/env node
// Counts the "script context at ban" dev-log lines of exported logs.
//   node scripts/analyze-ban-context.mjs <file> [<file> ...]
//   some-export | node scripts/analyze-ban-context.mjs
// Input may be plain text or JSON (the line is matched inside strings too).
// Prints aggregates only: detection type, share with script context, top
// resource/native pairs, txAdmin states. No player names or identifiers.

import { readFileSync } from 'node:fs';

const LINE = /script context at ban: type=(\S+) ([^\n"\\]*)/g;
const ENTRY = /^(\d+(?:\.\d+)?)s (\S+) (\S+) (\S+) (\S+) (\S+) x(\d+)$/;

export function parseBanContext(text) {
    const bans = [];
    for (const match of text.matchAll(LINE)) {
        const type = match[1];
        const rest = match[2].trim();
        const [actionsText, txText] = rest.split(' | txadmin=');
        const actions = [];
        if (actionsText !== 'none' && actionsText !== 'no script action') {
            for (const part of actionsText.split('; ')) {
                const entry = ENTRY.exec(part.trim());
                if (!entry) continue;
                actions.push({
                    ageSeconds: Number(entry[1]),
                    origin: entry[2],
                    resource: entry[3],
                    native: entry[4],
                    category: entry[5],
                    outcome: entry[6],
                    count: Number(entry[7]),
                });
            }
        }
        bans.push({ type, actions, txAdmin: txText ? txText.trim() : null });
    }
    return bans;
}

export function summarizeBanContext(bans) {
    const types = new Map();
    for (const ban of bans) {
        let row = types.get(ban.type);
        if (!row) {
            row = { type: ban.type, bans: 0, withScript: 0, withTxAdmin: 0, pairs: new Map(), outcomes: new Map() };
            types.set(ban.type, row);
        }
        row.bans += 1;
        if (ban.actions.length > 0) row.withScript += 1;
        if (ban.txAdmin || ban.actions.some((action) => action.origin === 'txadmin')) row.withTxAdmin += 1;
        const seen = new Set();
        for (const action of ban.actions) {
            const pair = `${action.origin} ${action.resource} ${action.native}`;
            if (!seen.has(pair)) {
                seen.add(pair);
                row.pairs.set(pair, (row.pairs.get(pair) ?? 0) + 1);
            }
            row.outcomes.set(action.outcome, (row.outcomes.get(action.outcome) ?? 0) + 1);
        }
    }
    return [...types.values()].sort((a, b) => b.bans - a.bans || a.type.localeCompare(b.type));
}

function top(map, limit) {
    return [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit);
}

export function formatBanContext(rows) {
    const total = rows.reduce((sum, row) => sum + row.bans, 0);
    const withScript = rows.reduce((sum, row) => sum + row.withScript, 0);
    const lines = [`${total} bans with a context line, ${withScript} with a script action in the 15 s before`];
    for (const row of rows) {
        const share = row.bans > 0 ? Math.round((row.withScript / row.bans) * 100) : 0;
        lines.push('');
        lines.push(`${row.type}: ${row.bans} bans, ${row.withScript} with script context (${share} %), ${row.withTxAdmin} with txAdmin`);
        for (const [pair, count] of top(row.pairs, 6)) lines.push(`  ${String(count).padStart(4)}  ${pair}`);
        const outcomes = top(row.outcomes, 6).map(([name, count]) => `${name}=${count}`).join(' ');
        if (outcomes) lines.push(`        outcomes: ${outcomes}`);
    }
    return lines.join('\n');
}

const invokedDirectly = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());
if (invokedDirectly) {
    const files = process.argv.slice(2);
    let text = '';
    if (files.length === 0) {
        text = readFileSync(0, 'utf8');
    } else {
        for (const file of files) text += readFileSync(file, 'utf8') + '\n';
    }
    const bans = parseBanContext(text);
    if (bans.length === 0) {
        console.log('no "script context at ban" line found');
    } else {
        console.log(formatBanContext(summarizeBanContext(bans)));
    }
}
