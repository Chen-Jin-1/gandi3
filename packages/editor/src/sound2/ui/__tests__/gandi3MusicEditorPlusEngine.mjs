/* Run: node src/sound2/ui/__tests__/gandi3MusicEditorPlusEngine.mjs */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';

const {window} = new JSDOM('', {runScripts: 'outside-only'});
window.eval(readFileSync(new URL('../../../../public/gandi3-music-editor-plus.js', import.meta.url), 'utf8'));
const {Engine, Model, Midi} = window.__GMW__;

const project = Model.createProject({bpm: 120, bars: 8});
const lead = Model.addTrack(project, {name: 'lead'});
const muted = Model.addTrack(project, {name: 'muted'});
const other = Model.addTrack(project, {name: 'not soloed'});
lead.notes = [Model.makeNote(60, 1, 2, 0.8), Model.makeNote(62, 3, 3, 0.8), Model.makeNote(64, 4, 1, 0.8)];
lead.audio = [{sampleId: 'clip', start: 1, dur: 4, offset: 0.25, gain: 1}];
lead.automation = [{target: 'vol', points: [{beat: 0, value: 0}, {beat: 8, value: 0.8}]}];
muted.mute = true;
muted.notes = other.notes = [Model.makeNote(65, 2, 1, 0.8)];
muted.automation = other.automation = [{target: 'vol', points: [{beat: 2, value: 0}, {beat: 3, value: 1}]}];
lead.solo = true;
[lead, muted, other].forEach(track => { track.fx = []; });

const automation = [];
const sourceStarts = [];
const contextLengths = [];
const parameter = () => ({value: 0, setValueAtTime: (v, t) => automation.push(['set', v, t]),
    linearRampToValueAtTime: (v, t) => automation.push(['ramp', v, t])});
const node = () => new Proxy({connect() {}}, {get(obj, prop) { return obj[prop] ??= parameter(); }});
window.OfflineAudioContext = class {
    constructor(channels, frames, sampleRate) { this.sampleRate = sampleRate; this.destination = node(); contextLengths.push(frames); }
    createBuffer(channels, length) { return {getChannelData: () => new Float32Array(length)}; }
    createBufferSource() { return {...node(), start: (...args) => sourceStarts.push(args)}; }
    createGain() { return node(); }
    createAnalyser() { return node(); }
    createBiquadFilter() { return node(); }
    createStereoPanner() { return node(); }
    createDynamicsCompressor() { return node(); }
    createConvolver() { return node(); }
    startRendering() { return Promise.resolve(); }
};
const engine = new Engine.MusicEngine();
engine.currentBpm = 60; // offline clip offsets and durations must use the project tempo
engine.buffers.set('clip', {duration: 10});
const notes = [];
engine.voice = (track, note, when) => notes.push([track.name, note.pitch, note.dur, when]);
await engine.render(project, {fromBeat: 2, toBeat: 4, tail: 0, sampleRate: 1000});
assert.deepEqual(contextLengths, [1000]);
assert.deepEqual(sourceStarts, [[0, 0.75, 1]]);
assert.deepEqual(notes, [['lead', 60, 1, 0], ['lead', 62, 1, 0.5]]);
assert.deepEqual(automation, [['set', 0.2, 0], ['ramp', 0.4, 1]]);
assert.equal(engine.currentBpm, 60);
await engine.render(project, {fromBeat: 2, toBeat: 4, tail: 0, onlyTrackId: muted.id, sampleRate: 1000});
assert.equal(notes.length, 2, 'mute still applies to stems');
await engine.render(project, {fromBeat: 2, toBeat: 4, tail: 0, onlyTrackId: other.id, sampleRate: 1000});
assert.deepEqual(notes.at(-1), ['not soloed', 65, 1, 0], 'other tracks’ solo settings do not affect this stem');

// Writer/reader round trip, plus bounded failures on truncated files and records.
const bytes = Uint8Array.from(Midi.write(project));
assert.ok(Midi.parse(bytes).tracks.length > 0);
assert.throws(() => Midi.parse(bytes.subarray(0, 10)), /MIDI/);
assert.throws(() => Midi.parse(bytes.subarray(0, bytes.length - 1)), /MIDI/);
assert.throws(() => Midi.parse(Uint8Array.from([...bytes, 0])), /MIDI/);
window.close();
console.log('Gandi3 Music Editor Plus engine regressions passed');
