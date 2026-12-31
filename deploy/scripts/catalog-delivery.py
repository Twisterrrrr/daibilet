#!/usr/bin/env python3
"""Transfer a complete public catalog cut to the native publisher's input."""

import argparse
import fcntl
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import signal
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
from urllib.parse import urlparse


MANIFEST = 'manifest.json'
MEDIA_INVENTORY = 'media-inventory.json'
MAX_MEDIA_INVENTORY = 64 * 1024**2
LATEST = 'latest.tar'
MAX_MANIFEST = 256 * 1024
MAX_DTO = 64 * 1024**2
MAX_MEDIA = 16 * 1024**2
MAX_ARCHIVE = 256 * 1024**2
CHUNK = 1024**2
SHA256 = re.compile(r'[0-9a-f]{64}\Z')


class DeliveryError(Exception):
    """A safe error code for logs and the service manager."""


def require(condition, code):
    if not condition:
        raise DeliveryError(code)


def now_ms():
    return time.time_ns() // 1_000_000


QA_POLICY = 'SPB_MSK_ISOLATED_900_V1'
def qa_transport(manifest, operation, state):
    if manifest.get('qaLeasePolicy') is None:
        require(not os.environ.get('DAIBILET_CATALOG_QA_LEASE'), 'QA_LEASE_MODE_MISMATCH')
        return
    require(os.environ.get('DAIBILET_CATALOG_QA_LEASE') == QA_POLICY, 'QA_LEASE_OPT_IN_REQUIRED')
    if operation == 'produce':
        require(state == Path('/var/lib/daibilet-catalog-producer/delivery'), 'QA_PRODUCER_STATE_REQUIRED')
    elif operation == 'pull':
        require(state == Path('/var/lib/daibilet-tc-stage-bf645448-root-inbox'), 'QA_RECEIVER_STATE_REQUIRED')
    else:
        require(state == Path('/opt/daibilet-staging-releases/tc-only-bf645448f055e32c7737982664a96f317dd51346/stage-inbox'), 'QA_ADMISSION_STATE_REQUIRED')
        for key in ('DATABASE_URL','DAIBILET_PG_CATALOG_PUBLISHER_URL'):
            u = urlparse(os.environ.get(key,''))
            require(u.hostname in ('127.0.0.1','localhost') and u.port == 5438 and u.path == '/daibilet_tc_native_stage_20261231b', 'QA_ADMISSION_DB_REQUIRED')


def freshness(manifest):
    require(manifest['builtAt'] <= now_ms() < manifest['expiresAt'], 'LEASE_EXPIRED_OR_CLOCK_SKEW')


def digest(value):
    require(isinstance(value, str) and SHA256.fullmatch(value), 'INVALID_DIGEST')
    return value


def manifest_inventory(raw, media_bytes=None):
    require(0 < len(raw) <= MAX_MANIFEST, 'MANIFEST_SIZE')
    try:
        manifest = json.loads(raw.decode('utf-8'))
        times = [manifest[key] for key in ('builtAt', 'expiresAt', 'staleUntil')]
        require(all(type(value) is int and 0 < value < 2**53 for value in times)
                and times[0] < times[1] <= times[2], 'INVALID_LEASE')
        span = times[1]-times[0]
        if manifest.get('qaLeasePolicy') is None:
            require(span <= 300000, 'ORDINARY_LEASE_MAX')
        else:
            require(manifest.get('qaLeasePolicy') == QA_POLICY and span == 900000, 'QA_LEASE_POLICY')
        cut = digest(manifest['cutDigest'])
        require(cut == manifest['eventsNativeSha256'] == manifest['media']['cutDigest'], 'CUT_MISMATCH')
        require(isinstance(manifest['cutId'], str) and manifest['cutId'], 'CUT_ID')
        require(type(manifest['eventsCount']) is int and manifest['eventsCount'] > 0, 'EMPTY_EVENTS')
        inventory = {
            'native.json': (cut, MAX_DTO, None),
            'places.json': (digest(manifest['placesExtensionSha256']), MAX_DTO, None),
        }
        cities = manifest['placesReceipts']
        require(cities and cities.keys() == manifest['placesCounts'].keys(), 'PLACES_RECEIPTS')
        for city, receipt in cities.items():
            require(receipt['city'] == city and receipt['cutDigest'] == cut
                    and receipt['cutId'] == manifest['cutId'], 'PLACES_CUT_MISMATCH')
        media = manifest['media']
        require(('inventory' in media) != ('bindings' in media), 'MEDIA_INVENTORY_SHAPE')
        if 'inventory' in media:
            require('providerUrls' not in media, 'MEDIA_INVENTORY_SHAPE')
            descriptor = media['inventory']
            size, count = descriptor['bytes'], descriptor['count']
            checksum = digest(descriptor['sha256'])
            require(type(descriptor['version']) is int and descriptor['version'] == 1
                    and type(size) is int and 0 < size <= MAX_MEDIA_INVENTORY
                    and type(count) is int and 0 <= count < 2**53, 'MEDIA_INVENTORY_DESCRIPTOR')
            inventory = {MEDIA_INVENTORY: (checksum, MAX_MEDIA_INVENTORY, size), **inventory}
            # A protected approval can be checked without the sidecar; exact media
            # members are discovered only after its bound bytes have been read.
            if media_bytes is None:
                return manifest, inventory
            require(len(media_bytes) == size and hashlib.sha256(media_bytes).hexdigest() == checksum,
                    'MEDIA_INVENTORY_DIGEST')
            media = json.loads(media_bytes.decode('utf-8'))
            require(media['cutDigest'] == cut and isinstance(media['bindings'], list)
                    and isinstance(media.get('providerUrls', []), list)
                    and len(media['bindings']) + len(media.get('providerUrls', [])) == count, 'MEDIA_INVENTORY_CONTENT')
        else:
            require(media_bytes is None, 'MEDIA_INVENTORY_UNEXPECTED')
        require(isinstance(media['bindings'], list) and isinstance(media.get('providerUrls', []), list), 'MEDIA_INVENTORY_CONTENT')
        for binding in media['bindings']:
            for role in ('original', 'delivery'):
                asset = binding[role]
                checksum, size = digest(asset['sha256']), asset['bytes']
                require(type(size) is int and 0 < size <= MAX_MEDIA, 'MEDIA_SIZE')
                name = 'media/' + checksum
                item = (checksum, MAX_MEDIA, size)
                require(inventory.setdefault(name, item) == item, 'MEDIA_SIZE_CONFLICT')
        return manifest, inventory
    except (AttributeError, KeyError, TypeError, ValueError, RecursionError) as exc:
        raise DeliveryError('INVALID_MANIFEST') from exc


def read_regular(path, limit):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    stream = os.fdopen(fd, 'rb')
    info = os.fstat(stream.fileno())
    if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= limit:
        stream.close()
        raise DeliveryError('INPUT_PATH_OR_SIZE')
    return stream


def copy_checked(source, target, limit, allow_empty=False):
    checksum = hashlib.sha256()
    total = 0
    while chunk := source.read(CHUNK):
        total += len(chunk)
        require(total <= limit, 'INPUT_SIZE')
        checksum.update(chunk)
        if target is not None:
            target.write(chunk)
    require(total > 0 or allow_empty, 'EMPTY_INPUT')
    return checksum.hexdigest(), total


def verify(stream, approval=None, output=None):
    with tarfile.open(fileobj=stream, mode='r|') as archive:
        entry = archive.next()
        require(entry and entry.name == MANIFEST and entry.type == tarfile.REGTYPE
                and 0 < entry.size <= MAX_MANIFEST, 'MANIFEST_MEMBER')
        raw = archive.extractfile(entry).read()
        require(approval is None or raw == approval, 'INDEPENDENT_APPROVAL_MISMATCH')
        manifest, expected = manifest_inventory(raw)
        if output is not None:
            (output / MANIFEST).write_bytes(raw)
            (output / 'media').mkdir()
        if MEDIA_INVENTORY in expected:
            entry = archive.next()
            checksum, limit, exact_size = expected[MEDIA_INVENTORY]
            require(entry and entry.name == MEDIA_INVENTORY and entry.type == tarfile.REGTYPE
                    and entry.size == exact_size and 0 < entry.size <= limit, 'MEDIA_INVENTORY_MEMBER')
            media_bytes = archive.extractfile(entry).read()
            manifest, expected = manifest_inventory(raw, media_bytes)
            expected.pop(MEDIA_INVENTORY)
            if output is not None:
                (output / MEDIA_INVENTORY).write_bytes(media_bytes)
        while entry := archive.next():
            require(entry.type == tarfile.REGTYPE and entry.name in expected, 'UNEXPECTED_MEMBER')
            checksum, limit, exact_size = expected.pop(entry.name)
            require(0 < entry.size <= limit and (exact_size is None or entry.size == exact_size), 'MEMBER_SIZE')
            with archive.extractfile(entry) as source:
                if output is None:
                    actual = copy_checked(source, None, limit)
                else:
                    with (output / entry.name).open('xb') as target:
                        actual = copy_checked(source, target, limit)
            require(actual == (checksum, entry.size), 'MEMBER_DIGEST')
        require(not expected, 'MISSING_MEMBER')
        return manifest, hashlib.sha256(raw).hexdigest()


def sync_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def check_state(state):
    info = state.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid()
            and stat.S_IMODE(info.st_mode) == 0o700, 'PRIVATE_STATE_REQUIRED')


def state_lock(state, name='lock'):
    check_state(state)
    fd = os.open(state / name, os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    lock = os.fdopen(fd, 'wb')
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError as exc:
        lock.close()
        raise DeliveryError('DELIVERY_BUSY') from exc
    return lock


def read_state(path):
    with read_regular(path, MAX_ARCHIVE) as source:
        return verify(source)


def publish_file(state, writer, approval=None):
    with state_lock(state):
        latest = state / LATEST
        # One fixed partial file. A crashed writer releases the lock, and any
        # partial file is discarded under that same lock on the next attempt.
        partial = state / '.incoming.tar'
        partial.unlink(missing_ok=True)
        try:
            with partial.open('xb') as target:
                writer(target)
                target.flush()
                os.fsync(target.fileno())
            with read_regular(partial, MAX_ARCHIVE) as source:
                manifest, checksum = verify(source, approval)
            try:
                previous, previous_checksum = read_state(latest)
            except FileNotFoundError:
                previous = None
            freshness(manifest)
            if previous is not None:
                require(manifest['builtAt'] >= previous['builtAt'], 'LATE_GENERATION')
                if manifest['builtAt'] == previous['builtAt']:
                    require(checksum == previous_checksum, 'GENERATION_CONFLICT')
                    sync_directory(state)
                    return 'DUPLICATE', manifest, checksum
            os.replace(partial, latest)
            sync_directory(state)
            return 'READY', manifest, checksum
        finally:
            partial.unlink(missing_ok=True)


def produce(state, cut):
    with read_regular(cut / MANIFEST, MAX_MANIFEST) as source:
        raw = source.read(MAX_MANIFEST + 1)
    manifest, inventory = manifest_inventory(raw)
    qa_transport(manifest, 'produce', state)
    if MEDIA_INVENTORY in inventory:
        _, limit, exact_size = inventory[MEDIA_INVENTORY]
        with read_regular(cut / MEDIA_INVENTORY, limit) as source:
            require(os.fstat(source.fileno()).st_size == exact_size, 'MEDIA_INVENTORY_MEMBER')
            media_bytes = source.read(exact_size + 1)
        manifest, inventory = manifest_inventory(raw, media_bytes)
    freshness(manifest)

    def pack(target):
        total = 0
        with tarfile.open(fileobj=target, mode='w', format=tarfile.USTAR_FORMAT) as archive:
            entry = tarfile.TarInfo(MANIFEST)
            entry.size = len(raw)
            archive.addfile(entry, io.BytesIO(raw))
            for name, (_, limit, _) in inventory.items():
                with read_regular(cut / name, limit) as source:
                    entry = tarfile.TarInfo(name)
                    entry.size = os.fstat(source.fileno()).st_size
                    total += entry.size + 1024
                    require(total <= MAX_ARCHIVE - 32768, 'ARCHIVE_QUOTA')
                    archive.addfile(entry, source)

    return publish_file(state, pack)


def pull(state, approval_path, config):
    with read_regular(approval_path, MAX_MANIFEST) as source:
        approval = source.read(MAX_MANIFEST + 1)
    manifest, _ = manifest_inventory(approval)
    qa_transport(manifest, 'pull', state)
    freshness(manifest)

    def download(target):
        command = ['/usr/bin/timeout', '--kill-after=5s', '90s', '/usr/bin/ssh', '-F', str(config),
                   '-oBatchMode=yes', '-oStrictHostKeyChecking=yes', '-oClearAllForwardings=yes',
                   '-oConnectTimeout=10', '-T', 'daibilet-dto-spb']
        with subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                              start_new_session=True) as process:
            try:
                _, size = copy_checked(process.stdout, target, MAX_ARCHIVE, allow_empty=True)
                require(process.wait() == 0, 'SSH_TRANSFER_FAILED')
                require(size > 0, 'EMPTY_INPUT')
            finally:
                if process.poll() is None:
                    os.killpg(process.pid, signal.SIGKILL)

    return publish_file(state, download, approval)


def admit_staging(state, approval_path, app):
    # The existing publisher owns the DB transaction, epoch and quarantine.
    require(os.environ.get('NODE_ENV') == 'test', 'STAGING_TEST_ENV_REQUIRED')
    for key in ('DATABASE_URL', 'DAIBILET_PG_CATALOG_PUBLISHER_URL'):
        url = urlparse(os.environ.get(key, ''))
        require(url.scheme in ('postgres', 'postgresql') and url.hostname == '127.0.0.1'
                and url.path == '/dot_spb_msk_lab', 'DISPOSABLE_CATALOG_REQUIRED')
    return admit_verified_cut(state, approval_path, app, '--city-first-review')


def admit_delivery(state, approval_path, app):
    require(os.environ.get('NODE_ENV') == 'production'
            and os.environ.get('DAIBILET_CATALOG_DELIVERY_ROLE') == 'consumer'
            and os.environ.get('DAIBILET_PG_TRANSACTIONAL_CATALOG') == '1',
            'DELIVERY_CONSUMER_REQUIRED')
    # The receiver may read the approval. Only the operator may replace it.
    require(os.geteuid() != 0 and approval_path.is_absolute() and '..' not in approval_path.parts,
            'PROTECTED_APPROVAL_REQUIRED')
    for parent in approval_path.parents:
        info = parent.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == 0 and info.st_mode & 0o022 == 0,
                'PROTECTED_APPROVAL_REQUIRED')
    return admit_verified_cut(state, approval_path, app, '--approved-delivery')


def admit_verified_cut(state, approval_path, app, mode):
    with read_regular(approval_path, MAX_MANIFEST) as source:
        if mode == '--approved-delivery':
            info = os.fstat(source.fileno())
            require(info.st_uid == 0 and info.st_mode & 0o022 == 0, 'PROTECTED_APPROVAL_REQUIRED')
        approval = source.read(MAX_MANIFEST + 1)
    run_id = f'dto-{os.getpid()}-{now_ms()}'
    with state_lock(state), tempfile.TemporaryDirectory(prefix='admit-', dir=state) as directory:
        output = Path(directory)
        with read_regular(state / LATEST, MAX_ARCHIVE) as source:
            manifest, checksum = verify(source, approval, output)
        qa_transport(manifest, 'admit', state)
        freshness(manifest)
        command = [str(app / 'apps/backend/node_modules/.bin/tsx'),
                   str(app / 'scripts/publish-local-catalog-pointer.mjs'),
                   str(output / 'native.json'), run_id, mode,
                   str(output / 'places.json'), str(output / MANIFEST)]
        if mode == '--approved-delivery':
            command.append(str(approval_path))
        native_v2 = mode == '--approved-delivery' and os.environ.get('DAIBILET_PG_CATALOG_ADMISSION_V2') == '1'
        if native_v2:
            # Reserve the full bounded native transaction plus DTO/sidecar preparation.
            require(manifest['expiresAt'] - now_ms() >= 60_000, 'NATIVE_V2_LEASE_BUDGET_HOLD')
        try:
            subprocess.run(command, cwd=app, check=True, timeout=60 if native_v2 else 25)
        except subprocess.TimeoutExpired as exc:
            if native_v2:
                raise DeliveryError('PUBLISHER_ACK_UNCERTAIN_VERIFY_POINTER') from exc
            raise
    return 'PUBLISHER_ACK', manifest, checksum


def observe(state):
    with state_lock(state, 'health.lock'):
        try:
            manifest, checksum = read_state(state / LATEST)
            freshness(manifest)
            code = 'FRESH_INBOX'
        except DeliveryError as exc:
            code = str(exc)
        except FileNotFoundError:
            code = 'REQUIRED_INPUT_MISSING'
        except (OSError, tarfile.TarError, ValueError):
            code = 'IO_OR_ARCHIVE_FAILURE'
        health = state / 'health.json'
        try:
            with read_regular(health, 4096) as source:
                previous = json.load(source).get('code')
        except (FileNotFoundError, ValueError, AttributeError, DeliveryError):
            previous = None
        if previous != code:
            event = 'RECOVERY' if code == 'FRESH_INBOX' else 'ALERT'
            details = {'event': 'catalog_delivery_health', 'kind': event, 'code': code}
            if event == 'RECOVERY':
                details.update(manifestSha256=checksum, expiresAt=manifest['expiresAt'])
            print(json.dumps(details), flush=True)
            partial = state / '.health.tmp'
            partial.unlink(missing_ok=True)
            with partial.open('x', encoding='utf-8') as target:
                json.dump({'code': code}, target)
                target.flush()
                os.fsync(target.fileno())
            os.replace(partial, health)
            sync_directory(state)
        return 0 if code == 'FRESH_INBOX' else 1


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--state', type=Path, required=True)
    commands = parser.add_subparsers(dest='action', required=True)
    commands.add_parser('produce').add_argument('cut', type=Path)
    commands.add_parser('serve')
    commands.add_parser('status')
    commands.add_parser('observe')
    client = commands.add_parser('pull')
    client.add_argument('--approval', type=Path, required=True)
    client.add_argument('--ssh-config', type=Path, required=True)
    for action in ('admit', 'admit-staging'):
        admission = commands.add_parser(action)
        admission.add_argument('--approval', type=Path, required=True)
        admission.add_argument('--app', type=Path, required=True)
    args = parser.parse_args()
    try:
        if args.action == 'observe':
            return observe(args.state)
        if args.action == 'produce':
            status, manifest, checksum = produce(args.state, args.cut)
        elif args.action == 'pull':
            status, manifest, checksum = pull(args.state, args.approval, args.ssh_config)
        elif args.action == 'admit':
            status, manifest, checksum = admit_delivery(args.state, args.approval, args.app)
        elif args.action == 'admit-staging':
            status, manifest, checksum = admit_staging(args.state, args.approval, args.app)
        else:
            check_state(args.state)
            # The open inode remains coherent if a new package is renamed in.
            with read_regular(args.state / LATEST, MAX_ARCHIVE) as source:
                manifest, checksum = verify(source)
                freshness(manifest)
                if args.action == 'serve':
                    source.seek(0)
                    shutil.copyfileobj(source, sys.stdout.buffer, CHUNK)
                    return 0
            status = 'FRESH_INBOX'
        print(json.dumps({'event': 'catalog_delivery', 'status': status, 'manifestSha256': checksum,
                          'builtAt': manifest['builtAt'], 'expiresAt': manifest['expiresAt']}))
        return 0
    except DeliveryError as exc:
        code = str(exc)
    except FileNotFoundError:
        code = 'REQUIRED_INPUT_MISSING'
    except subprocess.SubprocessError:
        code = 'STAGING_PUBLISHER_FAILED' if args.action == 'admit-staging' else 'PUBLISHER_FAILED'
    except (OSError, tarfile.TarError, ValueError):
        code = 'IO_OR_ARCHIVE_FAILURE'
    print(json.dumps({'event': 'catalog_delivery', 'status': 'FAILED', 'step': args.action, 'code': code}),
          file=sys.stderr)
    return 1


if __name__ == '__main__':
    sys.exit(main())
