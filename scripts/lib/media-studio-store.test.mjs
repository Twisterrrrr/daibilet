import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  acceptedArchive,
  buildProgress,
  buildStudioDecisionRows,
  decisionsCsv,
  exportSourcesMarkdown,
  importPilotPack,
  loadPilot,
  loadState,
  setAssignment,
  setDecision,
  setSettings,
} from './media-studio-store.mjs';

function makeSourceDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-src-'));
  fs.mkdirSync(path.join(dir, 'previews'));
  fs.writeFileSync(path.join(dir, 'previews', 'commons_1.jpg'), 'fake-jpeg', 'utf8');
  fs.writeFileSync(
    path.join(dir, 'recalc.json'),
    JSON.stringify([
      {
        place: { id: 'pdp:1', name: 'Золотой мост', city: 'Владивосток', lat: 43.11, lon: 131.89, placeType: 'ARCHITECTURE' },
        profile: 'gallery',
        wikidata: { qid: 'Q209832' },
        kept: [
          {
            id: 'commons:1',
            original_id: 'commons:1',
            source: 'commons',
            provider: 'Wikimedia Commons',
            title: 'Золотой мост',
            author: 'Ivan',
            license: { label: 'CC BY-SA 4.0', url: 'https://creativecommons.org/licenses/by-sa/4.0' },
            license_decision: 'ALLOW',
            identity_status: 'MATCH',
            identity_score: 100,
            identity_reasons: ['structured match: Wikidata P18 image of the resolved item'],
            quality_status: 'PASS',
            quality_reasons: [],
            publication_status: 'READY_FOR_QA',
            landingUrl: 'https://commons.wikimedia.org/wiki/File:Bridge.jpg',
            originalUrl: 'https://upload.wikimedia.org/bridge.jpg',
            directUrl: 'https://upload.wikimedia.org/thumb/bridge.jpg',
            width: 1600,
            height: 900,
          },
          {
            id: 'commons:2',
            source: 'commons',
            title: 'Другое фото',
            license: { label: 'CC BY 4.0' },
            license_decision: 'ALLOW',
            identity_status: 'PROBABLE',
            identity_score: 70,
            identity_reasons: ['strong signal: Commons category bound to the Wikidata item'],
            quality_status: 'PASS',
            publication_status: 'REVIEW',
            landingUrl: 'https://commons.wikimedia.org/wiki/File:Other.jpg',
            width: 1200,
            height: 800,
          },
        ],
      },
      { place: { id: 'pdp:2', name: 'Пусто', city: 'Тверь' }, kept: [] },
    ]),
    'utf8',
  );
  fs.writeFileSync(
    path.join(dir, 'pilot-input.json'),
    JSON.stringify([{ sourceKey: 'pdp:1', name: 'Золотой мост', city: 'Владивосток', address: 'Золотой мост, 1' }]),
    'utf8',
  );
  fs.writeFileSync(path.join(dir, 'coverage.json'), JSON.stringify({ places_total: 2 }), 'utf8');
  return dir;
}

test('importPilotPack copies the QA pack into the studio dir (idempotent)', () => {
  const src = makeSourceDir();
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-dest-'));
  const first = importPilotPack({ sourceDir: src, destDir: dest });
  assert.equal(first.files.includes('recalc.json'), true);
  assert.equal(first.previews_copied, 1);
  assert.equal(fs.existsSync(path.join(dest, 'pilot', 'recalc.json')), true);
  const second = importPilotPack({ sourceDir: src, destDir: dest });
  assert.equal(second.previews_copied, 0, 'previews are copied once');
  fs.rmSync(src, { recursive: true, force: true });
  fs.rmSync(dest, { recursive: true, force: true });
});

test('loadPilot merges input address and assigns buckets', () => {
  const src = makeSourceDir();
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-dest-'));
  importPilotPack({ sourceDir: src, destDir: dest });
  const pilot = loadPilot(path.join(dest, 'pilot'));
  assert.equal(pilot.places.length, 2);
  const place = pilot.places[0];
  assert.equal(place.address, 'Золотой мост, 1');
  assert.equal(place.bucket, 'ready');
  assert.equal(place.candidates.length, 2);
  assert.equal(place.candidates[0].publication_status, 'READY_FOR_QA');
  assert.equal(pilot.places[1].bucket, 'none');
  fs.rmSync(src, { recursive: true, force: true });
  fs.rmSync(dest, { recursive: true, force: true });
});

test('decisions, progress and assignments are persisted', () => {
  const src = makeSourceDir();
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-dest-'));
  importPilotPack({ sourceDir: src, destDir: dest });
  const pilot = loadPilot(path.join(dest, 'pilot'));
  const stateFile = path.join(dest, 'state.json');
  setDecision(stateFile, { candidateId: 'commons:1', placeId: 'pdp:1', qaDecision: 'ACCEPTED', note: 'ok' });
  setDecision(stateFile, { candidateId: 'commons:2', placeId: 'pdp:1', qaDecision: 'REJECTED', note: '' });
  setAssignment(stateFile, { candidateId: 'commons:1', purpose: 'hero' });
  setSettings(stateFile, { disabledProviders: ['pastvu'] });
  const state = loadState(stateFile);
  assert.equal(state.decisions['commons:1'].qa_decision, 'ACCEPTED');
  assert.equal(state.assignments['commons:1'], 'hero');
  assert.deepEqual(state.settings.disabledProviders, ['pastvu']);
  const progress = buildProgress(pilot.places, state);
  assert.equal(progress.accepted, 1);
  assert.equal(progress.rejected, 1);
  assert.equal(progress.candidates_total, 2);
  assert.equal(progress.places_complete, 1);
  assert.throws(() => setDecision(stateFile, { candidateId: 'x', qaDecision: 'MAYBE' }), /Bad qa_decision/);
  fs.rmSync(src, { recursive: true, force: true });
  fs.rmSync(dest, { recursive: true, force: true });
});

test('decision rows, csv, SOURCES.md and accepted archive carry decisions', () => {
  const src = makeSourceDir();
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-dest-'));
  importPilotPack({ sourceDir: src, destDir: dest });
  const pilot = loadPilot(path.join(dest, 'pilot'));
  const stateFile = path.join(dest, 'state.json');
  setDecision(stateFile, { candidateId: 'commons:1', placeId: 'pdp:1', qaDecision: 'ACCEPTED', note: 'hero shot' });
  const state = loadState(stateFile);
  const rows = buildStudioDecisionRows(pilot.places, state);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].qa_decision, 'ACCEPTED');
  assert.equal(rows[0].qa_note, 'hero shot');
  assert.equal(rows[0].address, 'Золотой мост, 1');
  assert.equal(rows[1].qa_decision, '');
  const csv = decisionsCsv(rows);
  assert.match(csv, /qa_decision/);
  assert.match(csv, /"ACCEPTED"/);
  const md = exportSourcesMarkdown(pilot.places, state);
  assert.match(md, /## Золотой мост \(Владивосток\)/);
  assert.match(md, /CC BY-SA 4\.0/);
  assert.equal(md.includes('Другое фото'), false, 'only accepted candidates go to SOURCES.md');
  const archive = acceptedArchive(pilot.places, state);
  assert.equal(archive.count, 1);
  assert.equal(archive.items[0].candidate_id, 'commons:1');
  fs.rmSync(src, { recursive: true, force: true });
  fs.rmSync(dest, { recursive: true, force: true });
});


