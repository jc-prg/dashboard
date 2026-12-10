<?php
// seclog-tail.php - serves new lines of the Nextcloud logs to the logpull container at home.
//
// Deploy on the webhosting (e.g. Strato) OUTSIDE the Nextcloud directory, adjust the CONFIG
// block, and put the token (not its hash) into LOGPULL_TOKEN of the dashboard's .env.
// Hash of the token:  php -r 'echo hash("sha256", "<token>"), "\n";'
//                 or  printf '%s' '<token>' | sha256sum
//
// Protocol (GET, header X-Seclog-Token):
//   ?file=nextcloud|audit&offset=<byte>&id=<file id the caller knows, empty at first>
//   offset=-1 with an empty id = start at the current end (skip the existing content)
// Answer (JSON): { id, offset, next_offset, size, data, more, gap }
//   data        complete lines from offset (at most MAX_BYTES), always ending with "\n"
//   id          identity of the file the data comes from (inode + hash of the first line)
//   more        true: call again right away with next_offset/id
//   gap         true: lines were lost (rotated twice, truncated) - reading restarted at 0
//
// Only the files listed in CONFIG can be read - no path comes from the request.

// ───────────── CONFIG ─────────────
const TOKEN_SHA256 = 'REPLACE_WITH_SHA256_OF_THE_TOKEN';
const FILES = [
    // Nextcloud config.php: 'logfile' (default: <datadirectory>/nextcloud.log)
    'nextcloud' => '/mnt/web123/a1/23/456789/htdocs/nextcloud-data/nextcloud.log',
    // 'logfile_audit' (default: <datadirectory>/audit.log) - empty string if not used
    'audit'     => '/mnt/web123/a1/23/456789/htdocs/nextcloud-data/audit.log',
];
// optional: only these client ips (e.g. the home WAN ip); empty = any
const ALLOWED_IPS = [];
const MAX_BYTES = 1048576;
// ──────────────────────────────────

header('Content-Type: application/json');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

function reply(int $status, array $body): void {
    http_response_code($status);
    echo json_encode($body, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
    exit;
}

if (ALLOWED_IPS && !in_array($_SERVER['REMOTE_ADDR'] ?? '', ALLOWED_IPS, true)) reply(403, ['error' => 'forbidden']);

$token = $_SERVER['HTTP_X_SECLOG_TOKEN'] ?? '';
if (strlen(TOKEN_SHA256) !== 64 || !is_string($token) || $token === ''
    || !hash_equals(TOKEN_SHA256, hash('sha256', $token))) {
    usleep(500000);
    reply(401, ['error' => 'unauthorized']);
}

$name = $_GET['file'] ?? '';
if (!is_string($name) || !array_key_exists($name, FILES)) reply(400, ['error' => 'unknown file']);
$path = FILES[$name];
if ($path === '') reply(404, ['error' => 'not configured']);

$offset = filter_var($_GET['offset'] ?? '0', FILTER_VALIDATE_INT, ['options' => ['min_range' => -1]]);
if ($offset === false) reply(400, ['error' => 'invalid offset']);
$knownId = $_GET['id'] ?? '';
if (!is_string($knownId) || strlen($knownId) > 128) reply(400, ['error' => 'invalid id']);

// identity of a file: inode (stable across rename) + hash of its first line (in case the
// filesystem reports no usable inode). Empty file -> id of the inode only.
function file_id(string $p): ?string {
    clearstatcache(true, $p);
    if (!is_file($p)) return null;
    $fh = @fopen($p, 'rb');
    if (!$fh) return null;
    $first = fgets($fh, 4096);
    fclose($fh);
    $ino = @fileinode($p) ?: 0;
    $head = ($first !== false && substr($first, -1) === "\n") ? substr(hash('sha256', $first), 0, 16) : '';
    return $ino . ':' . $head;
}

// ids of one file before and after its first line was complete must match
function same_file(string $a, string $b): bool {
    if ($a === $b) return true;
    [$ia, $ha] = array_pad(explode(':', $a, 2), 2, '');
    [$ib, $hb] = array_pad(explode(':', $b, 2), 2, '');
    if ($ia !== $ib || $ia === '0') return false;
    return $ha === '' || $hb === '';
}

// complete lines from $offset, at most MAX_BYTES -> [data, next_offset]
function read_lines(string $p, int $offset): array {
    $fh = @fopen($p, 'rb');
    if (!$fh) reply(500, ['error' => 'cannot open file']);
    fseek($fh, $offset);
    $chunk = (string) fread($fh, MAX_BYTES);
    $last = strrpos($chunk, "\n");
    if ($last === false) {
        if (strlen($chunk) < MAX_BYTES) { fclose($fh); return ['', $offset]; }
        // a single line longer than MAX_BYTES: skip it up to its newline
        $pos = $offset + strlen($chunk);
        while (($part = fread($fh, 65536)) !== false && $part !== '') {
            $nl = strpos($part, "\n");
            if ($nl !== false) { fclose($fh); return ['', $pos + $nl + 1]; }
            $pos += strlen($part);
        }
        fclose($fh);
        return ['', $offset];
    }
    fclose($fh);
    return [substr($chunk, 0, $last + 1), $offset + $last + 1];
}

$curId = file_id($path);
if ($curId === null) reply(404, ['error' => 'file not found']);
clearstatcache(true, $path);
$size = (int) filesize($path);

$gap = false;
// the caller still reads a file that has been rotated meanwhile -> finish it from <path>.1
if ($knownId !== '' && !same_file($knownId, $curId)) {
    $oldId = file_id($path . '.1');
    if ($oldId !== null && same_file($knownId, $oldId)) {
        clearstatcache(true, $path . '.1');
        $oldSize = (int) filesize($path . '.1');
        if ($offset >= 0 && $offset < $oldSize) {
            [$data, $next] = read_lines($path . '.1', $offset);
            if ($next > $offset) {
                reply(200, ['id' => $knownId, 'offset' => $offset, 'next_offset' => $next, 'size' => $oldSize,
                    'data' => $data, 'more' => true, 'gap' => false]);
            }
        }
    } else {
        $gap = true;                        // rotated more than once - the rest is gone
    }
    $offset = 0;
} elseif ($knownId === '' && $offset === -1) {
    reply(200, ['id' => $curId, 'offset' => $size, 'next_offset' => $size, 'size' => $size,
        'data' => '', 'more' => false, 'gap' => false]);
} elseif ($offset > $size || $offset < 0) {
    $gap = $offset > $size;                 // truncated
    $offset = 0;
}

[$data, $next] = read_lines($path, $offset);
reply(200, ['id' => $curId, 'offset' => $offset, 'next_offset' => $next, 'size' => $size,
    'data' => $data, 'more' => $next < $size && $next > $offset, 'gap' => $gap]);
