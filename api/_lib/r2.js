/* ═══════════════════════════════════════════════════════════
   Cloudflare R2 — presigned PUT URLs for creator video files

   R2 speaks the S3 API, so this is AWS Signature Version 4, hand-rolled
   with node:crypto. No dependency, which keeps the repo on Vercel's
   zero-config path with no package.json and no build step.

   The browser uploads DIRECTLY to R2 with the URL this produces. It has
   to: a Vercel function body caps out around 4.5 MB, and a video is
   bigger than that. The file never passes through our server.

   The signature covers host, content-type AND content-length, so a
   presigned URL cannot be reused to upload something else, or something
   larger than the size it was issued for.
   ═══════════════════════════════════════════════════════════ */

const crypto = require("crypto");

const REGION = "auto";          // R2 is always "auto"
const SERVICE = "s3";

function sha256Hex(v) {
  return crypto.createHash("sha256").update(v).digest("hex");
}
function hmac(key, v) {
  return crypto.createHmac("sha256", key).update(v).digest();
}

// Everything except A-Z a-z 0-9 - _ . ~ is percent-encoded. encodeURIComponent
// leaves ! ' ( ) * alone, which SigV4 does not, so they are finished by hand.
function enc(s) {
  return encodeURIComponent(s).replace(/[!'()*]/g, function (c) {
    return "%" + c.charCodeAt(0).toString(16).toUpperCase();
  });
}
// A key is a path: its slashes stay slashes, each segment is encoded.
function encPath(p) {
  return String(p).split("/").map(enc).join("/");
}

function stamps(now) {
  const iso = (now || new Date()).toISOString().replace(/[:-]|\.\d{3}/g, "");
  return { amzDate: iso, dateStamp: iso.slice(0, 8) };
}


/* ── The signer ───────────────────────────────────────────
   Parameterised on region and host so it can be driven with AWS's own
   published test vector, which is the only way to know the algorithm is
   right without live credentials. */

function presign(o) {
  const credentialScope = o.dateStamp + "/" + o.region + "/" + SERVICE + "/aws4_request";

  const canonicalQuery = o.query
    .concat([
      ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
      ["X-Amz-Credential", o.accessKeyId + "/" + credentialScope],
      ["X-Amz-Date", o.amzDate],
      ["X-Amz-Expires", String(o.expires)],
      ["X-Amz-SignedHeaders", o.signedHeaders],
      // Declares which payload hash the signature was built from. Without
      // it the server recomputes with the hash of an empty body and every
      // upload is rejected. Lower-case, and not one of the SignedHeaders:
      // this is exactly what the AWS SDK emits, verified against it.
      ["x-amz-content-sha256", "UNSIGNED-PAYLOAD"]
    ])
    .map(function (kv) { return [enc(kv[0]), enc(kv[1])]; })
    .sort(function (a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0; })
    .map(function (kv) { return kv[0] + "=" + kv[1]; })
    .join("&");

  const canonicalRequest = [
    o.method, o.canonicalUri, canonicalQuery,
    o.canonicalHeaders, o.signedHeaders, "UNSIGNED-PAYLOAD"
  ].join("\n");

  const stringToSign = [
    "AWS4-HMAC-SHA256", o.amzDate, credentialScope, sha256Hex(canonicalRequest)
  ].join("\n");

  const signature = crypto
    .createHmac("sha256", signingKeyFor(o.secretAccessKey, o.dateStamp, o.region))
    .update(stringToSign).digest("hex");

  return {
    signature: signature,
    query: canonicalQuery + "&X-Amz-Signature=" + signature,
    url: "https://" + o.host + o.canonicalUri + "?" + canonicalQuery +
         "&X-Amz-Signature=" + signature
  };
}

function signingKeyFor(secret, dateStamp, region) {
  return hmac(hmac(hmac(hmac("AWS4" + secret, dateStamp), region), SERVICE), "aws4_request");
}

/* ── Presign one PUT ──────────────────────────────────────
   Returns the URL plus the exact headers the browser must send. Send
   anything else and R2 rejects it, which is the point. */

function presignPut(opts) {
  const accountId = opts.accountId;
  const bucket    = opts.bucket;
  const key       = opts.key;
  const accessKey = opts.accessKeyId;
  const secret    = opts.secretAccessKey;
  const type      = opts.contentType || "application/octet-stream";
  const length    = opts.contentLength;
  const expires   = Math.min(Math.max(parseInt(opts.expiresIn, 10) || 600, 30), 3600);

  if (!accountId || !bucket || !key || !accessKey || !secret) {
    throw new Error("r2: missing config");
  }
  if (!Number.isInteger(length) || length <= 0) {
    throw new Error("r2: contentLength must be a positive integer");
  }

  const host = accountId + ".r2.cloudflarestorage.com";
  const canonicalUri = "/" + encPath(bucket) + "/" + encPath(key);

  const s = stamps(opts.now);
  const credentialScope = s.dateStamp + "/" + REGION + "/" + SERVICE + "/aws4_request";

  // Content-length and content-type are signed, so the upload is bound to
  // this exact size and type. Host is always signed.
  const signedHeaders = "content-length;content-type;host";
  const canonicalHeaders =
    "content-length:" + length + "\n" +
    "content-type:" + type + "\n" +
    "host:" + host + "\n";

  const signed = presign({
    method: "PUT", host: host, canonicalUri: canonicalUri, query: [],
    canonicalHeaders: canonicalHeaders, signedHeaders: signedHeaders,
    region: REGION, accessKeyId: accessKey, secretAccessKey: secret,
    amzDate: s.amzDate, dateStamp: s.dateStamp, expires: expires
  });

  return {
    url: signed.url,
    headers: { "Content-Type": type, "Content-Length": String(length) },
    key: key,
    expiresIn: expires
  };
}

/* ── Presigned GET, for serving a stored file back ────────
   Used by an admin view, never handed to a creator. */

function presignGet(opts) {
  const accountId = opts.accountId, bucket = opts.bucket, key = opts.key;
  const accessKey = opts.accessKeyId, secret = opts.secretAccessKey;
  const expires = Math.min(Math.max(parseInt(opts.expiresIn, 10) || 600, 30), 3600);
  if (!accountId || !bucket || !key || !accessKey || !secret) {
    throw new Error("r2: missing config");
  }

  const host = accountId + ".r2.cloudflarestorage.com";
  const canonicalUri = "/" + encPath(bucket) + "/" + encPath(key);
  const s = stamps(opts.now);
  const credentialScope = s.dateStamp + "/" + REGION + "/" + SERVICE + "/aws4_request";

  const signed = presign({
    method: "GET", host: host, canonicalUri: canonicalUri, query: [],
    canonicalHeaders: "host:" + host + "\n", signedHeaders: "host",
    region: REGION, accessKeyId: accessKey, secretAccessKey: secret,
    amzDate: s.amzDate, dateStamp: s.dateStamp, expires: expires
  });

  return { url: signed.url };
}

/* ── Where a creator's file lives ─────────────────────────
   Namespaced by code, with a random name so one creator cannot guess or
   overwrite another's object, and the creator's own filename never
   reaches the key. */

function objectKey(code, filename) {
  const safeCode = String(code || "unknown").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) || "unknown";
  const m = /\.([A-Za-z0-9]{1,5})$/.exec(String(filename || ""));
  const ext = m ? "." + m[1].toLowerCase() : ".mp4";
  const d = new Date().toISOString().slice(0, 10);
  return "videos/" + safeCode + "/" + d + "-" + crypto.randomBytes(12).toString("hex") + ext;
}

/* ── Config from the environment ──────────────────────────
   Returns null when R2 is not set up, so every caller can simply skip
   rather than each one re-checking four variables. */

function config() {
  const c = {
    accountId: process.env.R2_ACCOUNT_ID,
    bucket: process.env.R2_BUCKET,
    accessKeyId: process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY
  };
  return (c.accountId && c.bucket && c.accessKeyId && c.secretAccessKey) ? c : null;
}

/* ── Copy a remote image into R2 ──────────────────────────
   A platform thumbnail URL is signed and expires within hours, so the
   URL itself is worthless to store. The bytes are copied here instead.

   Never throws: a missing thumbnail is a cosmetic loss, and must not
   fail the capture that actually matters.  */

const THUMB_MAX_BYTES = 3 * 1024 * 1024;

async function storeImage(code, id, sourceUrl) {
  const cfg = config();
  if (!cfg || typeof sourceUrl !== "string" || !/^https:\/\//i.test(sourceUrl)) return null;

  try {
    const ctl = new AbortController();
    const t = setTimeout(function () { ctl.abort(); }, 8000);
    let res;
    try {
      res = await fetch(sourceUrl, { signal: ctl.signal, redirect: "follow" });
    } finally { clearTimeout(t); }
    if (!res.ok) return null;

    const type = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (!/^image\//.test(type)) return null;

    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > THUMB_MAX_BYTES) return null;

    const ext = ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp",
                   "image/heic": "heic", "image/avif": "avif" })[type] || "img";
    const safeCode = String(code || "unknown").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) || "unknown";
    const safeId = String(id || "").replace(/[^A-Za-z0-9-]/g, "").slice(0, 40) || "x";
    const key = "thumbs/" + safeCode + "/" + safeId + "." + ext;

    const signed = presignPut({
      accountId: cfg.accountId, bucket: cfg.bucket, key: key,
      accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey,
      contentType: type, contentLength: buf.length, expiresIn: 300
    });
    // Content-Length is set by the runtime from the body and matches what
    // was signed, so only the type is passed through.
    const up = await fetch(signed.url, {
      method: "PUT", headers: { "Content-Type": type }, body: buf
    });
    return up.ok ? { key: key, type: type, bytes: buf.length } : null;
  } catch (e) {
    return null;
  }
}

/* A short-lived GET for one stored object, made fresh on each page load.
   Nothing long-lived is ever stored or handed out. */
function viewUrl(key, seconds) {
  const cfg = config();
  if (!cfg || !key) return null;
  try {
    return presignGet({
      accountId: cfg.accountId, bucket: cfg.bucket, key: key,
      accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey,
      expiresIn: seconds || 900
    }).url;
  } catch (e) { return null; }
}

module.exports = { presignPut, presignGet, objectKey, config, storeImage, viewUrl,
                   _presign: presign, _stamps: stamps };
