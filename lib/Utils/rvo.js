import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import v8 from 'v8';
import { proto } from '../../WAProto/index.js';
import { downloadContentFromMessage } from './messages-media.js';
import { downloadMediaMessage, extractMessageContent, normalizeMessageContent } from './messages.js';
const STORE_LIMIT = 500;
const RECENT_LIMIT = 200;
const MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;
const STORE_DIR = process.env.RVO_STORE_DIR || path.join(process.cwd(), 'database', 'rvo-store');
const VIEW_ONCE_KEYS = ['viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension'];
const CONTAINER_KEYS = ['ephemeralMessage', 'documentWithCaptionMessage', 'deviceSentMessage', 'editedMessage', 'associatedChildMessage'];
const MEDIA_TYPES = {
    imageMessage: 'image',
    videoMessage: 'video',
    ptvMessage: 'video',
    audioMessage: 'audio',
    stickerMessage: 'sticker',
    documentMessage: 'document'
};
const silentLogger = {
    level: 'silent',
    info() {},
    error() {},
    warn() {},
    debug() {},
    trace() {},
    child() {
        return silentLogger;
    }
};
const store = globalThis.__reycodeRvoStore || (globalThis.__reycodeRvoStore = new Map());
const hashIndex = globalThis.__reycodeRvoHash || (globalThis.__reycodeRvoHash = new Map());
const thumbIndex = globalThis.__reycodeRvoThumb || (globalThis.__reycodeRvoThumb = new Map());
const recentList = globalThis.__reycodeRvoRecent || (globalThis.__reycodeRvoRecent = []);
const boundSockets = globalThis.__reycodeRvoBound || (globalThis.__reycodeRvoBound = new WeakSet());
function ensureStoreDir() {
    try {
        fs.mkdirSync(STORE_DIR, { recursive: true, mode: 0o700 });
        fs.chmodSync(STORE_DIR, 0o700);
        return true;
    }
    catch {
        return false;
    }
}
function recordFile(id) {
    if (!id) {
        return null;
    }
    return path.join(STORE_DIR, Buffer.from(String(id)).toString('base64url') + '.rvo');
}
function persistRecord(record) {
    if (!record?.id || !ensureStoreDir()) {
        return false;
    }
    const file = recordFile(record.id);
    const tmp = file + '.' + process.pid + '.tmp';
    try {
        fs.writeFileSync(tmp, v8.serialize(record), { mode: 0o600 });
        fs.renameSync(tmp, file);
        fs.chmodSync(file, 0o600);
        return true;
    }
    catch {
        try {
            fs.rmSync(tmp, { force: true });
        }
        catch {}
        return false;
    }
}
function removeRecord(id) {
    const file = recordFile(id);
    if (file) {
        try {
            fs.rmSync(file, { force: true });
        }
        catch {}
    }
}
export function toBuffer(value) {
    if (!value) {
        return undefined;
    }
    if (Buffer.isBuffer(value)) {
        return value;
    }
    if (value instanceof Uint8Array) {
        return Buffer.from(value);
    }
    if (typeof value === 'string') {
        try {
            return Buffer.from(value, 'base64');
        }
        catch {
            return undefined;
        }
    }
    if (value?.type === 'Buffer' && Array.isArray(value.data)) {
        return Buffer.from(value.data);
    }
    if (typeof value === 'object') {
        const keys = Object.keys(value);
        if (keys.length && keys.every((key) => /^\d+$/.test(key))) {
            return Buffer.from(keys.sort((a, b) => Number(a) - Number(b)).map((key) => Number(value[key])));
        }
    }
    return undefined;
}
function hashOf(value) {
    const buffer = toBuffer(value);
    return buffer?.length ? createHash('sha1').update(buffer).digest('hex') : '';
}
function cloneValue(value, depth = 0) {
    if (!value || typeof value !== 'object' || depth > 12) {
        return value;
    }
    if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
        return Buffer.from(value);
    }
    if (Array.isArray(value)) {
        return value.map((item) => cloneValue(item, depth + 1));
    }
    const out = {};
    for (const key of Object.keys(value)) {
        if (key.startsWith('$') || key === '__rvoRaw') {
            continue;
        }
        out[key] = cloneValue(value[key], depth + 1);
    }
    return out;
}
export function unwrapViewOnce(message) {
    let node = message?.__rvoRaw || message;
    let isViewOnce = false;
    const wrappers = [];
    for (let i = 0; node && typeof node === 'object' && i < 10; i++) {
        const viewOnceKey = VIEW_ONCE_KEYS.find((key) => node[key]?.message);
        if (viewOnceKey) {
            isViewOnce = true;
            wrappers.push(viewOnceKey);
            node = node[viewOnceKey].message;
            continue;
        }
        const containerKey = CONTAINER_KEYS.find((key) => node[key]?.message);
        if (containerKey) {
            node = node[containerKey].message;
            continue;
        }
        const normalized = normalizeMessageContent(node);
        if (normalized && normalized !== node) {
            node = normalized;
            continue;
        }
        break;
    }
    const content = extractMessageContent(node) || node;
    if (!content || typeof content !== 'object') {
        return { content: null, type: null, body: null, isViewOnce, wrappers, hasKeys: false };
    }
    if (typeof content.conversation === 'string') {
        return { content, type: 'conversation', body: content.conversation, isViewOnce, wrappers, hasKeys: true };
    }
    const type = Object.keys(content).find((key) => key.endsWith('Message') && key !== 'senderKeyDistributionMessage' && key !== 'messageContextInfo') || null;
    const body = type ? content[type] : null;
    if (body && typeof body === 'object' && body.viewOnce === true) {
        isViewOnce = true;
    }
    const hasKeys = Boolean(body && typeof body === 'object' && body.mediaKey && (body.directPath || body.url));
    return { content, type, body, isViewOnce, wrappers, hasKeys };
}
function indexRecord(record) {
    const parsed = unwrapViewOnce(record?.message);
    if (!parsed.hasKeys && !parsed.isViewOnce) {
        return;
    }
    const fileHash = toBuffer(parsed.body?.fileSha256);
    if (fileHash?.length) {
        hashIndex.set(fileHash.toString('hex'), record);
        while (hashIndex.size > STORE_LIMIT) {
            hashIndex.delete(hashIndex.keys().next().value);
        }
    }
    const thumbHash = hashOf(parsed.body?.jpegThumbnail);
    if (thumbHash) {
        thumbIndex.set(thumbHash, record);
        while (thumbIndex.size > STORE_LIMIT) {
            thumbIndex.delete(thumbIndex.keys().next().value);
        }
    }
    if (!recentList.some((item) => item.id && item.id === record.id)) {
        recentList.push(record);
    }
    while (recentList.length > RECENT_LIMIT) {
        recentList.shift();
    }
}
export function saveRawMessage(id, key, message, timestamp) {
    if (!message || typeof message !== 'object') {
        return null;
    }
    const raw = message.__rvoRaw || message;
    const parsed = unwrapViewOnce(raw);
    if (!parsed.isViewOnce && !parsed.hasKeys) {
        return null;
    }
    const cloned = cloneValue(raw);
    const clonedParsed = unwrapViewOnce(cloned);
    if (id) {
        const existing = store.get(id);
        if (existing && unwrapViewOnce(existing.message).hasKeys && !clonedParsed.hasKeys) {
            return existing;
        }
    }
    const record = {
        id: id || key?.id || null,
        key: key ? cloneValue(key) : id ? { id } : null,
        message: cloned,
        parsedType: clonedParsed.type,
        isViewOnce: clonedParsed.isViewOnce,
        hasKeys: clonedParsed.hasKeys,
        messageTimestamp: Number(timestamp || Math.floor(Date.now() / 1000))
    };
    if (record.id) {
        store.set(record.id, record);
        persistRecord(record);
        while (store.size > STORE_LIMIT) {
            const oldest = store.keys().next().value;
            store.delete(oldest);
            removeRecord(oldest);
        }
    }
    indexRecord(record);
    return record;
}
function pruneStore() {
    const cutoff = Date.now() - MAX_AGE_MS;
    for (const [id, record] of store) {
        const time = Number(record.messageTimestamp || 0) * 1000;
        if (time && time < cutoff) {
            store.delete(id);
            removeRecord(id);
        }
    }
    if (!ensureStoreDir()) {
        return;
    }
    try {
        for (const name of fs.readdirSync(STORE_DIR)) {
            if (!name.endsWith('.rvo')) {
                continue;
            }
            const file = path.join(STORE_DIR, name);
            if (fs.statSync(file).mtimeMs < cutoff) {
                fs.rmSync(file, { force: true });
            }
        }
    }
    catch {}
}
export function restoreRvoStore() {
    if (!ensureStoreDir()) {
        return 0;
    }
    let names = [];
    try {
        names = fs.readdirSync(STORE_DIR).filter((name) => name.endsWith('.rvo'));
    }
    catch {
        return 0;
    }
    let restored = 0;
    for (const name of names.slice(-STORE_LIMIT)) {
        const file = path.join(STORE_DIR, name);
        try {
            const record = v8.deserialize(fs.readFileSync(file));
            if (!record?.id || !record?.message) {
                throw new Error('invalid');
            }
            store.set(record.id, record);
            indexRecord(record);
            restored++;
        }
        catch {
            try {
                fs.rmSync(file, { force: true });
            }
            catch {}
        }
    }
    pruneStore();
    return restored;
}
restoreRvoStore();
if (!globalThis.__reycodeRvoPruneTimer) {
    globalThis.__reycodeRvoPruneTimer = setInterval(pruneStore, 6 * 60 * 60 * 1000);
    globalThis.__reycodeRvoPruneTimer.unref?.();
}
export function applyAndroidClientPayload(payload) {
    if (!payload?.userAgent || payload.devicePairingData) {
        return payload;
    }
    payload.userAgent.platform = proto.ClientPayload.UserAgent.Platform.ANDROID;
    payload.userAgent.osVersion = payload.userAgent.osVersion && payload.userAgent.osVersion !== '0.1' ? payload.userAgent.osVersion : '13';
    if ('webInfo' in payload) {
        delete payload.webInfo;
    }
    return payload;
}
function onProtoDecode(message) {
    if (!message || typeof message !== 'object') {
        return;
    }
    const parsed = unwrapViewOnce(message);
    if (!parsed.type || (!parsed.isViewOnce && !parsed.hasKeys)) {
        return;
    }
    const cloned = cloneValue(message);
    try {
        Object.defineProperty(message, '__rvoRaw', { value: cloned, enumerable: false, configurable: true });
    }
    catch {}
    if (parsed.hasKeys) {
        saveRawMessage(null, null, cloned);
    }
}
export function installRvoPatches() {
    try {
        const clientPayload = proto?.ClientPayload;
        if (clientPayload && !clientPayload.__reycodeRvoPatched && typeof clientPayload.encode === 'function') {
            const originalEncode = clientPayload.encode;
            clientPayload.encode = function (payload, writer) {
                try {
                    applyAndroidClientPayload(payload);
                }
                catch {}
                return originalEncode.call(this, payload, writer);
            };
            clientPayload.__reycodeRvoPatched = true;
        }
    }
    catch {}
    try {
        const messageProto = proto?.Message;
        if (messageProto && !messageProto.__reycodeRvoPatched && typeof messageProto.decode === 'function') {
            const originalDecode = messageProto.decode;
            messageProto.decode = function (...args) {
                const decoded = originalDecode.apply(this, args);
                try {
                    onProtoDecode(decoded);
                }
                catch {}
                return decoded;
            };
            messageProto.__reycodeRvoPatched = true;
        }
    }
    catch {}
}
export function attachRvoSocket(sock) {
    installRvoPatches();
    if (!sock?.ev || boundSockets.has(sock)) {
        return sock;
    }
    boundSockets.add(sock);
    const onUpsert = ({ messages }) => {
        if (!Array.isArray(messages)) {
            return;
        }
        for (const message of messages) {
            if (message?.message) {
                saveRawMessage(message.key?.id, message.key, message.message, message.messageTimestamp);
            }
        }
    };
    const onUpdate = (updates) => {
        if (!Array.isArray(updates)) {
            return;
        }
        for (const update of updates) {
            if (update?.key?.id && update?.update?.message) {
                saveRawMessage(update.key.id, update.key, update.update.message);
            }
        }
    };
    if (typeof sock.ev.prependListener === 'function') {
        sock.ev.prependListener('messages.upsert', onUpsert);
        sock.ev.prependListener('messages.update', onUpdate);
    }
    else {
        sock.ev.on('messages.upsert', onUpsert);
        sock.ev.on('messages.update', onUpdate);
    }
    return sock;
}
function findContextInfo(value, seen = new Set(), depth = 0) {
    if (!value || typeof value !== 'object' || depth > 8 || seen.has(value)) {
        return null;
    }
    seen.add(value);
    if (value.contextInfo && typeof value.contextInfo === 'object' && (value.contextInfo.stanzaId || value.contextInfo.quotedMessage)) {
        return value.contextInfo;
    }
    for (const key of Object.keys(value)) {
        if (key.startsWith('$') || key === 'quoted' || key === 'sock' || key === 'conn') {
            continue;
        }
        const found = findContextInfo(value[key], seen, depth + 1);
        if (found) {
            return found;
        }
    }
    return null;
}
function extractContext(m) {
    return m?.msg?.contextInfo || m?.contextInfo || findContextInfo(m?.raw?.message) || findContextInfo(m?.message) || findContextInfo(m?.quoted?.message) || null;
}
function collectCandidates(m, context, stanzaId) {
    const candidates = [];
    const seen = new Set();
    const add = (label, message, key) => {
        const raw = message?.message ? message.message : message;
        if (!raw || typeof raw !== 'object') {
            return;
        }
        if (raw.__rvoRaw && !seen.has(raw.__rvoRaw)) {
            seen.add(raw.__rvoRaw);
            candidates.push({ label: label + ':raw', message: raw.__rvoRaw, key: key || message?.key || null });
        }
        if (!seen.has(raw)) {
            seen.add(raw);
            candidates.push({ label, message: raw, key: key || message?.key || null });
        }
    };
    if (stanzaId && store.has(stanzaId)) {
        const record = store.get(stanzaId);
        add('store', record.message, record.key);
    }
    const stubs = [m?.quoted?.raw?.message, context?.quotedMessage, m?.quoted?.message].filter(Boolean);
    let stubType = null;
    for (const stub of stubs) {
        const parsed = unwrapViewOnce(stub);
        stubType = stubType || parsed.type;
        const fileHash = toBuffer(parsed.body?.fileSha256);
        if (fileHash?.length && hashIndex.has(fileHash.toString('hex'))) {
            const record = hashIndex.get(fileHash.toString('hex'));
            add('hash', record.message, record.key);
        }
        const thumbHash = hashOf(parsed.body?.jpegThumbnail);
        if (thumbHash && thumbIndex.has(thumbHash)) {
            const record = thumbIndex.get(thumbHash);
            add('thumb', record.message, record.key);
        }
    }
    if (stubType) {
        for (let i = recentList.length - 1; i >= 0; i--) {
            const record = recentList[i];
            if (record.parsedType === stubType && record.hasKeys && (!record.key?.remoteJid || record.key.remoteJid === m.chat || record.id === stanzaId)) {
                add('recent', record.message, record.key);
                break;
            }
        }
    }
    if (m?.quoted?.raw?.message) {
        add('quotedRaw', m.quoted.raw.message, m.quoted.raw.key || m.quoted.key);
    }
    if (context?.quotedMessage) {
        add('contextQuoted', context.quotedMessage, m?.quoted?.key);
    }
    if (m?.quoted?.message) {
        add('quoted', m.quoted.message, m?.quoted?.key);
    }
    return candidates;
}
function prepareBody(body) {
    const out = { ...body };
    for (const key of ['mediaKey', 'fileEncSha256', 'fileSha256']) {
        const buffer = toBuffer(body[key]);
        if (buffer) {
            out[key] = buffer;
        }
    }
    return out;
}
async function downloadOnce(body, type, key, sock) {
    const mediaType = MEDIA_TYPES[type];
    const sendType = type === 'ptvMessage' ? 'videoMessage' : type;
    try {
        const stream = await downloadContentFromMessage(body, mediaType);
        const chunks = [];
        for await (const chunk of stream) {
            chunks.push(chunk);
        }
        const buffer = Buffer.concat(chunks);
        if (buffer.length) {
            return buffer;
        }
    }
    catch {}
    const message = {
        key: key || { remoteJid: 'status@broadcast', id: 'rvo', fromMe: false },
        message: { [sendType]: body }
    };
    const buffer = await downloadMediaMessage(message, 'buffer', {}, {
        logger: silentLogger,
        reuploadRequest: sock?.updateMediaMessage
    });
    if (Buffer.isBuffer(buffer) && buffer.length) {
        return buffer;
    }
    throw new Error('Buffer hasil dekripsi kosong.');
}
async function decryptMedia(body, type, key, sock) {
    if (!MEDIA_TYPES[type]) {
        throw new Error('Tipe media tidak didukung: ' + type);
    }
    const prepared = prepareBody(body);
    try {
        return await downloadOnce(prepared, type, key, sock);
    }
    catch (error) {
        if (typeof sock?.updateMediaMessage === 'function' && key?.id) {
            const sendType = type === 'ptvMessage' ? 'videoMessage' : type;
            const updated = await sock.updateMediaMessage({ key, message: { [sendType]: prepared } });
            const updatedBody = updated?.message?.[sendType];
            if (updatedBody) {
                return downloadOnce(prepareBody(updatedBody), type, key, sock);
            }
        }
        throw error;
    }
}
export async function sendRvo(jid, m, options = {}) {
    const sock = this;
    if (jid && typeof jid === 'object') {
        options = m || {};
        m = jid;
        jid = m.chat || m.key?.remoteJid;
    }
    attachRvoSocket(sock);
    const quotedOptions = options.quoted ? { quoted: options.quoted } : {};
    const reply = (text) => sock.sendMessage(jid, { text }, quotedOptions);
    const context = extractContext(m);
    const stanzaId = m?.quoted?.id || m?.quoted?.key?.id || context?.stanzaId || '';
    if (!m?.quoted && !context?.quotedMessage) {
        return reply('Cara penggunaan:\n*Reply* pesan view once-nya, lalu ketik perintah rvo.');
    }
    const candidates = collectCandidates(m, context, stanzaId).map((candidate) => ({
        ...candidate,
        parsed: unwrapViewOnce(candidate.message)
    }));
    const typed = candidates.filter((candidate) => candidate.parsed.type);
    if (!typed.length) {
        return reply('Payload view once kosong. Kirim pesan sekali lihat yang baru, lalu reply dengan rvo.');
    }
    if (!typed.some((candidate) => candidate.parsed.isViewOnce)) {
        return reply('Pesan itu bukan *view once*.');
    }
    const withKeys = typed.filter((candidate) => MEDIA_TYPES[candidate.parsed.type] && candidate.parsed.hasKeys);
    const withoutKeys = typed.filter((candidate) => MEDIA_TYPES[candidate.parsed.type] && !candidate.parsed.hasKeys);
    let lastError = null;
    for (const candidate of withKeys) {
        const { type, body } = candidate.parsed;
        try {
            const buffer = await decryptMedia(body, type, candidate.key, sock);
            const caption = body.caption || '';
            const content = type === 'imageMessage'
                ? { image: buffer, caption }
                : type === 'ptvMessage'
                    ? { video: buffer, ptv: true, mimetype: body.mimetype || 'video/mp4' }
                    : type === 'videoMessage'
                        ? { video: buffer, caption, mimetype: body.mimetype || 'video/mp4' }
                        : type === 'audioMessage'
                            ? { audio: buffer, mimetype: body.mimetype || 'audio/ogg; codecs=opus', ptt: Boolean(body.ptt) }
                            : type === 'stickerMessage'
                                ? { sticker: buffer }
                                : { document: buffer, mimetype: body.mimetype || 'application/octet-stream', fileName: body.fileName || 'viewonce-' + Date.now(), caption };
            return await sock.sendMessage(jid, content, quotedOptions);
        }
        catch (error) {
            lastError = error;
        }
    }
    if (!withKeys.length && !withoutKeys.length) {
        for (const candidate of typed) {
            const { type, body, content, wrappers } = candidate.parsed;
            if (type === 'conversation' || type === 'extendedTextMessage') {
                const text = type === 'conversation' ? body : body?.text || body?.caption || '';
                if (text) {
                    return sock.sendMessage(jid, { text: '*View Once (' + (wrappers[0] || 'Text') + ')*\n\n' + text }, quotedOptions);
                }
                continue;
            }
            try {
                const relay = JSON.parse(JSON.stringify(content));
                if (relay[type] && typeof relay[type] === 'object') {
                    delete relay[type].viewOnce;
                }
                return await sock.relayMessage(jid, relay, {});
            }
            catch (error) {
                lastError = error;
            }
        }
    }
    if (!withKeys.length && withoutKeys.length) {
        lastError = new Error('Pesan asli belum terekam di store bot saat dikirim. Kirim pesan view once BARU sekarang, lalu reply dengan rvo.');
    }
    const thumbnail = typed.find((candidate) => candidate.parsed.body?.jpegThumbnail)?.parsed.body?.jpegThumbnail;
    const thumbBuffer = toBuffer(thumbnail);
    if (thumbBuffer?.length) {
        return sock.sendMessage(jid, {
            image: thumbBuffer,
            caption: '*Thumbnail Fallback*\n> _' + (lastError?.message || 'Media penuh tidak tersedia.') + '_'
        }, quotedOptions);
    }
    return reply('Gagal membongkar view once: ' + (lastError?.message || 'Media sudah kedaluwarsa atau belum terekam.'));
}
installRvoPatches();
