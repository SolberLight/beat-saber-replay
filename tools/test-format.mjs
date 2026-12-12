// Reads the file written by tests/FormatRoundTrip (the mod's C# writer) with the viewer's decoder.
import { readFileSync } from 'node:fs';
import { decodeReplay } from '../src/ReplayViewer/wwwroot/js/model.js';

const file = process.argv[2];
const { header, sections } = await decodeReplay(new Uint8Array(readFileSync(file)));
let failures = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) failures++; };

check(header.level.name === 'Tricky "quoted" \\ back\\slash\n newline — ünïcödé 曲', 'string escaping + unicode survives');
check(header.level.nan === null, 'NaN written as null');
check(JSON.stringify(header.level.pos) === JSON.stringify([1.5, -2.25, 0]), `vector written compactly (${JSON.stringify(header.level.pos)})`);
check(header.level.rot.length === 4 && Math.abs(header.level.rot[3] - 0.9) < 1e-6, 'quaternion written');
check(header.level.mappers.join() === 'a,b' && header.level.empty.length === 0, 'arrays + empty arrays');
check(header.level.nested[0][1] === 2.5 && header.level.nested[1].x === true, 'nested arrays/objects and commas');

const fr = sections.frames;
check(fr.stride === 31 && fr.count === 500, `frames: stride ${fr.stride}, count ${fr.count}`);
let exact = true;
for (let i = 0; i < fr.count && exact; i++) for (let k = 0; k < 31; k++) if (fr.data[i * 31 + k] !== Math.fround(i * 100 + k + 0.25)) { exact = false; break; }
check(exact, 'all 15,500 frame floats round-trip exactly (alignment + growth OK)');
const ns = sections.noteSamples.data;
check(sections.noteSamples.count === 2 && ns[0] === 7 && Math.abs(ns[4] - 9) < 1e-6 && Math.abs(ns[7] - 0.7071068) < 1e-6 && ns[9] === 7, 'note samples');
const ws = sections.wallSamples.data;
check(sections.wallSamples.count === 1 && ws[9] === 36 && ws[4] === 20, 'wall samples');

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll format checks passed');
process.exit(failures ? 1 : 0);
