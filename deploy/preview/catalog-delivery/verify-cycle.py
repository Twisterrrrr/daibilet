"""Exercise the real SSH inbox, publisher, API and rollback on a disposable loopback DB."""

import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tarfile
import tempfile
import time
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlparse
from urllib.request import urlopen


DB = 'dot_spb_msk_lab'
APP_DSN = 'postgresql://fixture:fixture@127.0.0.1:5432/' + DB
PROOFS = {
    'A': '789a3349b016d8f08e61a0c5929a38e3c63dd6359ea834e0ed04fd768528d5be',
    'B': 'b2f8184aae9a3e3e2ae9e099572b08655c76a08685023c9b96f8e4b87c758969',
}


def check(ok, name):
    if not ok:
        raise AssertionError(name)
    print('PASS', name, flush=True)


def json_bytes(payload):
    return json.dumps(payload, ensure_ascii=False, separators=(',', ':')).encode()


def sha(data):
    return hashlib.sha256(data).hexdigest()


def generation(root, fixtures, label, name, now):
    historical = fixtures / f'physical-{label}.tar.gz'
    assert sha(historical.read_bytes()) == PROOFS[label]
    output = root / name
    output.mkdir()
    (output / 'media').mkdir()
    with tarfile.open(historical) as source:
        for member in source:
            if not member.isfile():
                continue
            path = member.name.removeprefix(f'{label}-physical/')
            assert path in ('manifest.json', 'native.json', 'places.json') or (
                path.startswith('media/') and len(path) == 70 and '/' not in path[6:])
            (output / path).write_bytes(source.extractfile(member).read())
    native_path, places_path, manifest_path = (output / name for name in ('native.json', 'places.json', 'manifest.json'))
    dto, places, manifest = (json.loads(path.read_bytes()) for path in (native_path, places_path, manifest_path))
    lease = {'builtAt': now, 'expiresAt': now + 180_000, 'staleUntil': now + 900_000}
    dto.update(lease)
    native = json_bytes(dto)
    manifest.update(lease, eventsNativeSha256=sha(native), cutDigest=sha(native))
    manifest['media']['cutDigest'] = manifest['cutDigest']
    for city, receipt in manifest['placesReceipts'].items():
        receipt.update(builtAt=now, cutDigest=manifest['cutDigest'])
        slice_ = places['cities'][city]
        slice_['source']['sourceBuiltAt'] = now
        slice_['generatedAt'] = datetime.fromtimestamp(now / 1000, timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
    native_path.write_bytes(native)
    places_path.write_bytes(json_bytes(places))
    manifest['placesExtensionSha256'] = sha(places_path.read_bytes())
    manifest_path.write_bytes(json_bytes(manifest))
    return output, places['cities']['moskva']['cards'][0]['row']['name']


def sql(statement, role='fixture', succeeds=True):
    connection = f'postgresql://{role}:{role}@127.0.0.1:5432/{DB}'
    result = subprocess.run(['psql', '-X', '-v', 'ON_ERROR_STOP=1', '-At', connection],
                            input=statement.encode(), capture_output=True, timeout=15)
    if bool(result.returncode) == succeeds:
        raise AssertionError(result.stderr.decode())
    return (result.stdout if succeeds else result.stderr).decode().strip()


def request(path):
    try:
        with urlopen('http://127.0.0.1:4000' + path, timeout=3) as response:
            return response.status, json.load(response), response.headers
    except HTTPError as exc:
        return exc.code, json.load(exc), exc.headers


def wait_for(probe, timeout=14):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            if result := probe():
                return result
        except (URLError, TimeoutError, ConnectionError):
            pass
        time.sleep(0.15)
    raise TimeoutError('API observer did not converge')


def run_cycle(app, fixtures, work):
    state = work / 'receiver'
    producer = work / 'producer'
    for directory in (state, producer):
        directory.mkdir(mode=0o700)
    script = app / 'deploy/scripts/catalog-delivery.py'
    env = {**os.environ, 'NODE_ENV': 'test', 'DATABASE_URL': APP_DSN,
           'DAIBILET_PG_CATALOG_PUBLISHER_URL': f'postgresql://lab_publisher:lab_publisher@127.0.0.1:5432/{DB}',
           'DAIBILET_PG_CATALOG_READER_URL': f'postgresql://lab_reader:lab_reader@127.0.0.1:5432/{DB}',
           'DAIBILET_PG_TRANSACTIONAL_CATALOG': '1', 'DAIBILET_PG_IDLE_POLL': '1',
           'DAIBILET_PG_COMMITTED_LKG': str(state / 'pg-committed-lkg.json'),
           'DAIBILET_PG_REVIEW_PLACES_SCOPE': 'moskva', 'DAIBILET_CATALOG_REBUILD_MODE': 'off',
           'DAIBILET_PUBLIC_STARTUP_WARM': '0', 'TEP_AUTO_SYNC_ENABLED': '0'}

    def command(*args, **kwargs):
        return subprocess.run(args, cwd=app, env=env, capture_output=True, timeout=32, **kwargs)

    def delivery(directory, *args, succeeds=True):
        result = command(sys.executable, script, '--state', directory, *args)
        if bool(result.returncode) == succeeds:
            raise AssertionError((result.stdout + result.stderr).decode())
        return result.stdout.decode().strip()

    key, host = work / 'key', work / 'host'
    for path in (key, host):
        command('ssh-keygen', '-q', '-N', '', '-t', 'ed25519', '-f', path, check=True)
    authorized = work / 'authorized_keys'
    authorized.write_text(f'restrict,command="{sys.executable} {script} --state {producer} serve" '
                          + key.with_suffix('.pub').read_text())
    authorized.chmod(0o600)
    hosts = work / 'known_hosts'
    hosts.write_text('[127.0.0.1]:22222 ' + host.with_suffix('.pub').read_text())
    client = work / 'ssh_config'
    client.write_text('Host daibilet-dto-spb\n HostName 127.0.0.1\n Port 22222\n User root\n'
                      f' IdentityFile {key}\n UserKnownHostsFile {hosts}\n'
                      ' GlobalKnownHostsFile /dev/null\n IdentitiesOnly yes\n')
    server = work / 'sshd_config'
    server.write_text(f'ListenAddress 127.0.0.1\nPort 22222\nHostKey {host}\nAuthorizedKeysFile {authorized}\n'
                      'PermitRootLogin forced-commands-only\nPasswordAuthentication no\n')
    Path('/run/sshd').mkdir(exist_ok=True)
    with (work / 'api.log').open('wb') as log, (work / 'sshd.log').open('wb') as ssh_log:
        sshd = subprocess.Popen(['/usr/sbin/sshd', '-D', '-e', '-f', server], stderr=ssh_log)
        api = subprocess.Popen([app / 'apps/backend/node_modules/.bin/tsx', app / 'apps/backend/src/server-entry.ts'],
                               cwd=app, env=env, stdout=log, stderr=log, start_new_session=True)
        try:
            health = json.loads(delivery(state, 'observe', succeeds=False))
            check(health['kind'] == 'ALERT' and health['code'] == 'REQUIRED_INPUT_MISSING', 'synthetic alert for missing cut')
            check(not delivery(state, 'observe', succeeds=False), 'duplicate alert suppressed')
            wait_for(lambda: request('/api/health')[0] == 200)
            check(request('/api/public/events?limit=3')[0] == 503, 'Events fail closed before first verified epoch')
            scoped = '/api/public/venues?city=moskva&counts=0&limit=24'
            check(request(scoped)[0] == 503, 'Places fail closed before first verified epoch')
            check('permission denied' in sql('SELECT catalog_pointer.rollback_local(0,NULL);', 'lab_reader', False),
                  'reader cannot roll back the pointer')

            def receive(cut):
                delivery(producer, 'produce', cut)
                delivery(state, 'pull', '--approval', cut / 'manifest.json', '--ssh-config', client)

            def admit(cut, succeeds=True):
                return delivery(state, 'admit-staging', '--approval', cut / 'manifest.json', '--app', app, succeeds=succeeds)

            def active():
                return sql("SELECT epoch || '|' || checksum FROM catalog_pointer.active_snapshot;").split('|')

            def places_epoch(epoch, expected):
                status, payload, headers = request(scoped)
                return status == 200 and headers.get('X-Catalog-Epoch') == epoch and payload['venues'][0]['name'] == expected

            def events_venue(expected):
                status, payload, headers = request('/api/public/events?limit=24')
                return status == 200 and 'no-store' in headers.get('Cache-Control', '') and payload['total'] == 14 and any(
                    row['id'] == 'p06-event-1' and row['venue'] == expected and not row.get('purchaseUrl')
                    for row in payload['items'])

            ms = time.time_ns() // 1_000_000
            a, name_a = generation(work, fixtures, 'A', 'cut-a', ms - 4000)
            b, name_b = generation(work, fixtures, 'B', 'cut-b', ms - 2000)
            check(name_a != name_b, 'archive A and B have distinct Places content')
            receive(a)
            check(json.loads(delivery(state, 'observe'))['kind'] == 'RECOVERY', 'synthetic recovery after SSH delivery')
            check(not delivery(state, 'observe'), 'duplicate recovery suppressed')
            check('"PUBLISHER_ACK"' in admit(a), 'native publisher acknowledged A after verified SSH delivery')
            ea, sha_a = active()
            check(ea == '1' and wait_for(lambda: places_epoch(ea, name_a)), 'HTTP serves Places A at epoch 1')
            check(events_venue(name_a), 'Events A has 14 display-only rows and the same venue as Places A')

            def widget():
                status, payload, _ = request('/api/public/events/p06-show-1')
                return status, [(item['id'], item.get('purchaseReady'), item.get('purchaseUrl')) for item in payload['sessions']]

            def teplohod_widget():
                status, payload, _ = request('/api/public/events/rc2-teplohod-widget')
                if status != 200 or not payload['sessions']:
                    return None
                slot = payload['sessions'][0]
                event = payload['event']
                url = urlparse(slot.get('purchaseUrl') or event.get('purchaseUrl') or '')
                return slot['id'], slot.get('purchaseReady'), url.hostname, parse_qs(url.query)

            def event_page_place(expected):
                status, payload, headers = request('/api/public/events/p06-show-1')
                return status == 200 and payload['event']['venue'] == expected and 'no-store' in headers.get('Cache-Control', '') and all(
                    item.get('venueTitle') == expected for item in payload['sessions'])

            ready_a = widget()
            check(ready_a[0] == 200 and len(ready_a[1]) == 2 and all(row[1] and row[2] for row in ready_a[1]),
                  'Ticketscloud EventPage has two exact current widget bindings')
            ready_tep = teplohod_widget()
            check(ready_tep and ready_tep[0] == 'rc2-tep-session' and ready_tep[1] and ready_tep[2] == 'account.teplohod.info'
                  and ready_tep[3].get('event_id') == ['123456'], 'Teplohod EventPage resolves exact provider event and session')
            check(event_page_place(name_a), 'EventPage and sessions use the committed venue for A')
            receive(b)
            check('"PUBLISHER_ACK"' in admit(b), 'native publisher acknowledged B after verified SSH delivery')
            eb, sha_b = active()
            check(eb == '2' and sha_b != sha_a and wait_for(lambda: places_epoch(eb, name_b)), 'HTTP serves Places B at epoch 2')
            check(events_venue(name_b), 'Events B and Places B use the same committed cut')
            check(event_page_place(name_b) and widget() == ready_a and teplohod_widget() == ready_tep,
                  'EventPage adopts venue B and preserves both providers’ widget bindings')

            sql('UPDATE "EventOffer" SET "priceRub"=1001 WHERE id=\'p06-a-offer-1\';')
            rollback_sql = f"SELECT catalog_pointer.rollback_local(2,'{sha_a}');"
            check('COMMERCIAL_IDENTITY_HOLD' in sql(rollback_sql, 'lab_rollback', False) and active() == ['2', sha_b],
                  'changed current offer blocks rollback and keeps B')
            sql('UPDATE "EventOffer" SET "priceRub"=1000 WHERE id=\'p06-a-offer-1\';')
            onset = time.monotonic()
            check(sql(rollback_sql, 'lab_rollback') == '3' and active() == ['3', sha_a], 'native rollback restores exact A checksum at epoch 3')
            check(wait_for(lambda: places_epoch('3', name_a)), 'same API serves A after rollback without restart')
            check(events_venue(name_a), 'Events and Places both return A after rollback')
            check(event_page_place(name_a), 'EventPage venue returns to A after rollback')
            print(json.dumps({'rollbackMs': (time.monotonic() - onset) * 1000, 'a': sha_a, 'b': sha_b}), flush=True)
            check(widget() == ready_a and teplohod_widget() == ready_tep,
                  'exact Ticketscloud and Teplohod links and readiness unchanged after rollback')
            check('stale rollback' in sql(rollback_sql, 'lab_rollback', False), 'old expected epoch cannot roll back again')
            admit(b, succeeds=False)
            check(active() == ['3', sha_a], 'replay of B cannot replace rolled-back A')
            replay, _ = generation(work, fixtures, 'B', 'b-renewed', time.time_ns() // 1_000_000)
            receive(replay)
            admit(replay, succeeds=False)
            check(active() == ['3', sha_a], 'B semantic quarantine rejects a renewed lease')

            sql('REVOKE SELECT ON catalog_pointer.active_snapshot FROM lab_reader;')
            check(wait_for(lambda: request(scoped)[0] == 503), 'revoked reader grant fails closed after warm cache')
            sql('GRANT SELECT ON catalog_pointer.active_snapshot TO lab_reader;')
            check(wait_for(lambda: places_epoch('3', name_a)), 'restored reader grant recovers same epoch without restart')
            adopted = [json.loads(line) for line in (work / 'api.log').read_text().splitlines()
                       if line.startswith('{"event":"catalog_pointer_adopted"')]
            check([entry['epoch'] for entry in adopted] == ['1', '2', '3']
                  and len({entry['pid'] for entry in adopted}) == 1, 'one actual API PID adopted epochs 1, 2 and 3')
            check('catalog disk staleness' not in (work / 'api.log').read_text(), 'pointer mode does not alert on unused disk snapshot')
        finally:
            if api.poll() is None:
                os.killpg(api.pid, signal.SIGTERM)
            sshd.terminate()
            api.wait(timeout=10)
            sshd.wait(timeout=10)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--app', type=Path, required=True)
    parser.add_argument('--fixtures', type=Path, required=True)
    parser.add_argument('--work', type=Path, required=True)
    args = parser.parse_args()
    assert sql('SELECT current_database();') == DB
    args.work.mkdir(mode=0o700)
    run_cycle(args.app.resolve(), args.fixtures.resolve(), args.work.resolve())
