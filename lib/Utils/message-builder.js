/*
 * Message builders for ReyCodeBaileys.
 * Inspired by MessageBuilder (NIXCODE) by Nixel, contributors: Ahmad tumbuh kembang.
 * Credit to the original author. Do not claim this work as your own original work.
 * Original project: https://whatsapp.com/channel/0029VbCV1ck8fewpdNb2TY2k
 */
import { randomUUID, randomBytes } from 'crypto';
import { spawn } from 'child_process';
import https from 'https';
import http from 'http';
import { generateWAMessageFromContent, prepareWAMessageMedia } from './messages.js';
import { generateMessageIDV2 } from './generics.js';

export const MessageBuilderVersion = '1.0.0-reycode';

const isPlainObject = value => !!value && typeof value === 'object' && !Array.isArray(value) && !Buffer.isBuffer(value);

function assertString(value, name) {
    if (typeof value !== 'string') throw new TypeError(`${name} must be a string`);
    return value;
}

function assertPlainObject(value, name) {
    if (!isPlainObject(value)) throw new TypeError(`${name} must be a plain object`);
    return value;
}

export function extractInlineEntities(text, options = {}) {
    const { extract = true, hyperlink = true, citation = true, latex = true } = options;
    if (!extract) return { text, ie: [], inline_entities: [] };
    const ie = [];
    const inline_entities = [];
    let result = '';
    let last = 0;
    let linkIndex = 0;
    let citationIndex = 1;
    let latexIndex = 0;
    const pattern = /\[([^\]]*)\]([<(])([^)>]+)[)>]/g;
    let match;
    while ((match = pattern.exec(text)) !== null) {
        const [full, raw, open, target] = match;
        const label = raw.trim();
        const url = target.trim();
        let key;
        let entity;
        let data;
        if (open === '<') {
            if (!latex) continue;
            const [expr = '', width, height, fontHeight, padding] = label.split('|');
            key = `REYCODE_LATEX_${latexIndex++}`;
            data = { type: 'latex', ie: { key, text: expr, url, width, height, font_height: fontHeight, padding } };
            entity = {
                key,
                metadata: {
                    latex_expression: expr,
                    latex_image: { url, width: Number(width) || 100, height: Number(height) || 100 },
                    font_height: Number(fontHeight) || 83.333333333333,
                    padding: Number(padding) || 15,
                    __typename: 'GenAILatexItem'
                }
            };
        } else if (label) {
            if (!hyperlink) continue;
            const trusted = !url.startsWith('!');
            const cleanUrl = trusted ? url : url.slice(1);
            key = `REYCODE_HYPERLINK_${linkIndex++}`;
            data = { type: 'hyperlink', ie: { key, text: label, url: cleanUrl, is_trusted: trusted } };
            entity = {
                key,
                metadata: {
                    display_name: label,
                    is_trusted: trusted,
                    url: cleanUrl,
                    __typename: 'GenAIInlineLinkItem'
                }
            };
        } else {
            if (!citation) continue;
            key = `REYCODE_CITATION_${citationIndex - 1}`;
            data = { type: 'citation', ie: { reference_id: citationIndex, key, text: '', url } };
            entity = {
                key,
                metadata: {
                    reference_id: citationIndex,
                    reference_url: url,
                    reference_title: url,
                    reference_display_name: url,
                    sources: [],
                    __typename: 'GenAISearchCitationItem'
                }
            };
            citationIndex += 1;
        }
        result += text.slice(last, match.index) + `{{${key}}}${open === '<' ? (label.split('|')[0] || 'image') : url}{{/${key}}}`;
        last = match.index + full.length;
        ie.push(data);
        inline_entities.push(entity);
    }
    result += text.slice(last);
    return { text: result, ie, inline_entities };
}

async function waitAllPromises(input) {
    if (input && typeof input.then === 'function') return waitAllPromises(await input);
    if (Array.isArray(input)) return Promise.all(input.map(waitAllPromises));
    if (isPlainObject(input)) {
        const entries = await Promise.all(Object.entries(input).map(async ([key, value]) => [key, await waitAllPromises(value)]));
        return Object.fromEntries(entries);
    }
    return input;
}

export class Toolkit {
    static extractIE(text, options) {
        return extractInlineEntities(text, options);
    }

    static async resize(buffer, width, height, fit = 'cover') {
        try {
            const sharpModule = await import('sharp');
            const sharp = sharpModule.default || sharpModule;
            return await sharp(buffer).resize(width, height, { fit, position: 'center', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
        } catch {
            return buffer;
        }
    }

    static async toJpegThumbnail(buffer, width = 300, height = 300) {
        if (!Buffer.isBuffer(buffer) || !buffer.length) return null;
        try {
            const sharpModule = await import('sharp');
            const sharp = sharpModule.default || sharpModule;
            return await sharp(buffer).resize(width, height, { fit: 'cover', position: 'center' }).jpeg({ quality: 80 }).toBuffer();
        } catch {}
        const viaFfmpeg = await new Promise(resolve => {
            const chunks = [];
            let settled = false;
            const done = value => { if (!settled) { settled = true; resolve(value); } };
            try {
                const ffmpeg = spawn('ffmpeg', ['-v', 'error', '-i', 'pipe:0', '-vf', `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`, '-frames:v', '1', '-q:v', '6', '-f', 'mjpeg', 'pipe:1']);
                ffmpeg.stdout.on('data', chunk => chunks.push(chunk));
                ffmpeg.on('error', () => done(null));
                ffmpeg.on('close', code => done(code === 0 && chunks.length ? Buffer.concat(chunks) : null));
                ffmpeg.stdin.on('error', () => {});
                ffmpeg.stdin.end(buffer);
            } catch { done(null); }
        });
        if (viaFfmpeg?.length) return viaFfmpeg;
        if (buffer[0] === 0xff && buffer[1] === 0xd8) return buffer;
        return null;
    }

    static waitAllPromises(input) {
        return waitAllPromises(input);
    }

    static async fetchBuffer(url, options = {}, { silent = true } = {}) {
        try {
            return await new Promise((resolve, reject) => {
                const request = (target, redirects) => {
                    const client = target.startsWith('https:') ? https : http;
                    const req = client.get(target, { headers: { 'user-agent': 'Mozilla/5.0', accept: 'image/*,video/*,*/*' } }, res => {
                        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
                            res.resume();
                            if (redirects >= 5) return reject(new Error('Too many redirects'));
                            return request(new URL(res.headers.location, target).toString(), redirects + 1);
                        }
                        if (res.statusCode < 200 || res.statusCode >= 300) {
                            res.resume();
                            return reject(new Error(`HTTP ${res.statusCode}`));
                        }
                        const chunks = [];
                        res.on('data', chunk => chunks.push(chunk));
                        res.on('end', () => resolve(Buffer.concat(chunks)));
                        res.on('error', reject);
                    });
                    req.setTimeout(20000, () => req.destroy(new Error('Fetch timeout')));
                    req.on('error', reject);
                };
                request(String(url), 0);
            });
        } catch (error) {
            if (silent) return Buffer.alloc(0);
            throw error;
        }
    }

    static async finalUrl(url) {
        try {
            return await new Promise(resolve => {
                const request = (target, redirects) => {
                    const client = target.startsWith('https:') ? https : http;
                    const req = client.get(target, { headers: { 'user-agent': 'Mozilla/5.0', range: 'bytes=0-0' } }, res => {
                        const location = res.headers.location;
                        res.resume();
                        if ([301, 302, 303, 307, 308].includes(res.statusCode) && location && redirects < 5) {
                            return request(new URL(location, target).toString(), redirects + 1);
                        }
                        resolve(target);
                    });
                    req.setTimeout(5000, () => { req.destroy(); resolve(url); });
                    req.on('error', () => resolve(url));
                };
                request(String(url), 0);
            });
        } catch {
            return url;
        }
    }

    static async toUrl(client, path, mediaType = 'document') {
        if (!path) throw new Error('Url or buffer needed');
        const media = await prepareWAMessageMedia(
            { [mediaType]: Buffer.isBuffer(path) ? path : { url: path } },
            { upload: client.waUploadToServer, jid: '@newsletter' }
        );
        return Object.values(media)[0]?.url;
    }

    static async resolveMedia(client, media, mediaType = 'image', options = {}) {
        const { resolveUrl = false, result = 'url', resize = false, width = 300, height = 300 } = options;
        if (Array.isArray(media)) {
            return Promise.all(media.map(item => Toolkit.resolveMedia(client, item, mediaType, options)));
        }
        if (!media) return undefined;
        const isUrl = typeof media === 'string' && /^https?:\/\/.+/i.test(media);
        if (isUrl && result === 'url' && /\.whatsapp\.net\//i.test(media)) return media;
        if (isUrl && result === 'url' && !resolveUrl) return Toolkit.finalUrl(media);
        let buffer = Buffer.isBuffer(media) ? media : null;
        if (!buffer && isUrl) buffer = await Toolkit.fetchBuffer(media);
        if (!buffer && typeof media === 'string') buffer = Buffer.from(media, 'base64');
        if (!buffer?.length) return undefined;
        if (resize) buffer = await Toolkit.resize(buffer, width, height);
        if (result === 'buffer') return buffer;
        if (result === 'base64') return buffer.toString('base64');
        return Toolkit.toUrl(client, buffer, mediaType);
    }

    static getMp4Duration(buffer, { silent = true } = {}) {
        try {
            if (!Buffer.isBuffer(buffer) || buffer.length < 8) throw new Error('Invalid buffer');
            let offset = 0;
            while (offset < buffer.length - 8) {
                const size = buffer.readUInt32BE(offset);
                if (size < 8 || offset + size > buffer.length) throw new Error('Invalid atom size');
                const type = buffer.toString('ascii', offset + 4, offset + 8);
                if (type === 'moov') {
                    let child = offset + 8;
                    const end = offset + size;
                    while (child < end - 8) {
                        const childSize = buffer.readUInt32BE(child);
                        if (childSize < 8 || child + childSize > end) throw new Error('Invalid child atom size');
                        if (buffer.toString('ascii', child + 4, child + 8) === 'mvhd') {
                            const version = buffer.readUInt8(child + 8);
                            if (version === 0) {
                                const timescale = buffer.readUInt32BE(child + 20);
                                return timescale ? buffer.readUInt32BE(child + 24) / timescale : 0;
                            }
                            const timescale = buffer.readUInt32BE(child + 32);
                            return timescale ? Number(buffer.readBigUInt64BE(child + 36)) / timescale : 0;
                        }
                        child += childSize;
                    }
                }
                offset += size;
            }
            throw new Error('No mvhd found');
        } catch (error) {
            if (silent) return 0;
            throw error;
        }
    }

    static getMp4Preview(videoBuffer, options = {}) {
        const { result = 'buffer', resize = true, width = 300, height = 300, silent = true } = options;
        return new Promise(resolve => {
            const fail = () => resolve(result === 'base64' ? '' : Buffer.alloc(0));
            if (!Buffer.isBuffer(videoBuffer) || !videoBuffer.length) return fail();
            const time = options.time ?? Math.min(Toolkit.getMp4Duration(videoBuffer) * 0.2, 10);
            const chunks = [];
            let settled = false;
            const done = async buffer => {
                if (settled) return;
                settled = true;
                if (!buffer?.length) return fail();
                const output = resize ? await Toolkit.resize(buffer, width, height) : buffer;
                resolve(result === 'base64' ? output.toString('base64') : output);
            };
            try {
                const ffmpeg = spawn('ffmpeg', ['-ss', String(time), '-i', 'pipe:0', '-vframes', '1', '-vcodec', 'png', '-f', 'image2pipe', 'pipe:1']);
                ffmpeg.stdout.on('data', chunk => chunks.push(chunk));
                ffmpeg.on('error', () => done(Buffer.alloc(0)));
                ffmpeg.on('close', () => done(Buffer.concat(chunks)));
                ffmpeg.stdin.on('error', () => {});
                ffmpeg.stdin.end(videoBuffer);
            } catch {
                if (silent) fail();
                else throw new Error('ffmpeg preview failed');
            }
        });
    }

    static stringifyEscaped(object) {
        return JSON.stringify(object).replace(/[\u007f-\uffff]/g, char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
    }
}

class BaseBuilder {
    constructor() {
        this._title = '';
        this._subtitle = '';
        this._body = '';
        this._footer = '';
        this._contextInfo = {};
        this._extraPayload = {};
    }

    setTitle(title) { this._title = assertString(title, 'Title'); return this; }
    setSubtitle(subtitle) { this._subtitle = assertString(subtitle, 'Subtitle'); return this; }
    setBody(body) { this._body = assertString(body, 'Body'); return this; }
    setFooter(footer) { this._footer = assertString(footer, 'Footer'); return this; }
    setContextInfo(object) { this._contextInfo = assertPlainObject(object, 'ContextInfo'); return this; }
    addPayload(object) { Object.assign(this._extraPayload, assertPlainObject(object, 'Payload')); return this; }
}

const nativeFlowSpecials = ['mpm', 'cta_catalog', 'send_location', 'call_permission_request', 'wa_payment_transaction_details', 'automated_greeting_message_view_catalog'];

const nativeFlowNodes = (buttons = [], additionalNodes = []) => {
    const firstName = buttons[0]?.name;
    const special = nativeFlowSpecials.includes(firstName);
    return [
        {
            tag: 'biz',
            attrs: {
                actual_actors: '2',
                host_storage: '2',
                privacy_mode_ts: Math.floor(Date.now() / 1000).toString()
            },
            content: [
                {
                    tag: 'interactive',
                    attrs: { type: 'native_flow', v: '1' },
                    content: [{ tag: 'native_flow', attrs: special ? { v: '2', name: firstName } : { v: '9', name: 'mixed' } }]
                },
                {
                    tag: 'quality_control',
                    attrs: { source_type: 'third_party' }
                }
            ]
        },
        ...additionalNodes
    ];
};

export class Button extends BaseBuilder {
    #client;

    constructor(client) {
        super();
        if (!client) throw new Error('Socket is required');
        this.#client = client;
        this._buttons = [];
        this._data = undefined;
        this._params = {};
        this._selectionIndex = -1;
        this._sectionIndex = -1;
    }

    loadFrom(message) {
        const interactive = message?.interactiveMessage;
        if (!interactive) throw new Error('interactiveMessage not found');
        const { interactiveMessage, ...extra } = message;
        this._extraPayload = extra;
        this._title = interactive.header?.title || '';
        this._subtitle = interactive.header?.subtitle || '';
        this._body = interactive.body?.text || '';
        this._footer = interactive.footer?.text || '';
        this._contextInfo = interactive.contextInfo || {};
        const header = interactive.header || {};
        this._data = header.imageMessage ? { imageMessage: header.imageMessage }
            : header.videoMessage ? { videoMessage: header.videoMessage }
            : header.documentMessage ? { documentMessage: header.documentMessage }
            : header.productMessage ? { productMessage: header.productMessage }
            : undefined;
        const nativeFlow = interactive.nativeFlowMessage || {};
        this._buttons = (nativeFlow.buttons || []).map(button => ({
            ...button,
            buttonParamsJson: typeof button.buttonParamsJson === 'string' ? button.buttonParamsJson : JSON.stringify(button.buttonParamsJson || {})
        }));
        try {
            this._params = typeof nativeFlow.messageParamsJson === 'string' ? JSON.parse(nativeFlow.messageParamsJson || '{}') : (nativeFlow.messageParamsJson || {});
        } catch {
            this._params = {};
        }
        this._selectionIndex = this._buttons.map(button => button.name).lastIndexOf('single_select');
        this._sectionIndex = -1;
        if (this._selectionIndex >= 0) {
            try {
                const params = JSON.parse(this._buttons[this._selectionIndex].buttonParamsJson || '{}');
                if (params.sections?.length) this._sectionIndex = params.sections.length - 1;
            } catch {}
        }
        return this;
    }

    setImage(path, options = {}) {
        if (!path) throw new Error('Url or buffer needed');
        this._data = { image: Buffer.isBuffer(path) ? path : { url: path }, ...options };
        return this;
    }

    setDocument(path, options = {}) {
        if (!path) throw new Error('Url or buffer needed');
        this._data = { document: Buffer.isBuffer(path) ? path : { url: path }, ...options };
        return this;
    }

    setMedia(object) { this._data = assertPlainObject(object, 'Media'); return this; }
    clearButtons() { this._buttons = []; this._selectionIndex = -1; this._sectionIndex = -1; return this; }
    setParams(object) { this._params = assertPlainObject(object, 'Params'); return this; }

    addButton(name, params) {
        this._buttons.push({ name, buttonParamsJson: typeof params === 'string' ? params : JSON.stringify(params || {}) });
        return this;
    }

    addSelection(title, options = {}) {
        this.addButton('single_select', { title, sections: [], ...options });
        this._selectionIndex = this._buttons.length - 1;
        this._sectionIndex = -1;
        return this;
    }

    makeSection(title = '', highlightLabel = '') {
        if (this._selectionIndex < 0) throw new Error('You need to create a selection first');
        const params = JSON.parse(this._buttons[this._selectionIndex].buttonParamsJson);
        params.sections.push({ title, highlight_label: highlightLabel, rows: [] });
        this._sectionIndex = params.sections.length - 1;
        this._buttons[this._selectionIndex].buttonParamsJson = JSON.stringify(params);
        return this;
    }

    makeRow(header = '', title = '', description = '', id = '') {
        if (this._selectionIndex < 0 || this._sectionIndex < 0) throw new Error('You need to create a selection and a section first');
        const params = JSON.parse(this._buttons[this._selectionIndex].buttonParamsJson);
        params.sections[this._sectionIndex].rows.push({ header, title, description, id });
        this._buttons[this._selectionIndex].buttonParamsJson = JSON.stringify(params);
        return this;
    }

    addReply(displayText = '', id = '', options = {}) { return this.addButton('quick_reply', { display_text: displayText, id, ...options }); }
    addCall(displayText = '', id = '', options = {}) { return this.addButton('cta_call', { display_text: displayText, id, ...options }); }
    addReminder(displayText = '', id = '', options = {}) { return this.addButton('cta_reminder', { display_text: displayText, id, ...options }); }
    addCancelReminder(displayText = '', id = '', options = {}) { return this.addButton('cta_cancel_reminder', { display_text: displayText, id, ...options }); }
    addAddress(displayText = '', id = '', options = {}) { return this.addButton('address_message', { display_text: displayText, id, ...options }); }
    addLocation(displayText = 'Kirim Lokasi', options = {}) {
        if (isPlainObject(displayText)) {
            options = displayText;
            displayText = options.display_text || 'Kirim Lokasi';
        }
        return this.addButton('send_location', { display_text: displayText || 'Kirim Lokasi', ...options });
    }
    addUrl(displayText = '', url = '', webviewInteraction = false, options = {}) {
        return this.addButton('cta_url', { display_text: displayText, url, webview_interaction: webviewInteraction, ...options });
    }
    addCopy(displayText = '', copyCode = '', options = {}) { return this.addButton('cta_copy', { display_text: displayText, copy_code: copyCode, ...options }); }

    async toCard() {
        let media = {};
        if (this._data) {
            media = await prepareWAMessageMedia(this._data, { upload: this.#client.waUploadToServer }).catch(error => {
                if (String(error).includes('Invalid media type')) return this._data;
                throw error;
            });
        }
        return {
            header: { title: this._title, subtitle: this._subtitle, hasMediaAttachment: !!this._data, ...media },
            body: { text: this._body },
            footer: { text: this._footer },
            nativeFlowMessage: { messageParamsJson: JSON.stringify(this._params), buttons: this._buttons }
        };
    }

    async build(jid, { messageId, ...options } = {}) {
        const card = await this.toCard();
        return generateWAMessageFromContent(jid, {
            ...this._extraPayload,
            interactiveMessage: { ...card, contextInfo: this._contextInfo }
        }, { messageId: messageId || generateMessageIDV2(), ...options });
    }

    async send(jid, { messageId, additionalNodes = [], ...options } = {}) {
        const message = await this.build(jid, { messageId, ...options });
        await this.#client.relayMessage(message.key.remoteJid, message.message, {
            messageId: message.key.id,
            additionalNodes: nativeFlowNodes(this._buttons, additionalNodes),
            ...options
        });
        return message;
    }
}

export class ButtonV2 extends BaseBuilder {
    #client;

    constructor(client) {
        super();
        if (!client) throw new Error('Socket is required');
        this.#client = client;
        this._buttons = [];
        this._image = undefined;
        this._data = undefined;
        this._latitude = undefined;
        this._longitude = undefined;
        this._headerMode = 'location';
    }

    loadFrom(message) {
        const buttonsMessage = message?.buttonsMessage;
        if (!buttonsMessage) throw new Error('buttonsMessage not found');
        const { buttonsMessage: _ignored, ...extra } = message;
        this._extraPayload = extra;
        this._title = buttonsMessage.locationMessage?.name || '';
        this._subtitle = buttonsMessage.locationMessage?.address || '';
        this._body = buttonsMessage.contentText || '';
        this._footer = buttonsMessage.footerText || '';
        this._contextInfo = buttonsMessage.contextInfo || {};
        this._buttons = [...(buttonsMessage.buttons || [])];
        this._image = buttonsMessage.locationMessage?.jpegThumbnail || undefined;
        this._latitude = buttonsMessage.locationMessage?.degreesLatitude;
        this._longitude = buttonsMessage.locationMessage?.degreesLongitude;
        const data = { ...buttonsMessage };
        for (const key of ['contentText', 'footerText', 'contextInfo', 'buttons', 'headerType', 'locationMessage', 'viewOnce']) delete data[key];
        this._data = Object.keys(data).length ? data : undefined;
        return this;
    }

    addButton(displayText = '', buttonId = randomUUID()) {
        this._buttons.push({ buttonId, buttonText: { displayText }, type: 1 });
        return this;
    }

    addRawButton(object) {
        this._buttons.push(assertPlainObject(object, 'Button'));
        return this;
    }

    setRawThumbnail(thumbnail) {
        if (!thumbnail) throw new Error('Thumbnail needed');
        this._image = { base64: thumbnail, is_raw: true };
        return this;
    }

    setThumbnail(path) {
        if (!path) throw new Error('Url or buffer needed');
        this._image = path;
        return this;
    }

    setMedia(object) { this._data = assertPlainObject(object, 'Media'); return this; }

    setLocation(latitude, longitude) {
        this._latitude = Number(latitude);
        this._longitude = Number(longitude);
        return this;
    }

    setCoordinates(latitude, longitude) { return this.setLocation(latitude, longitude); }

    setHeaderMode(mode) {
        if (!['location', 'image', 'text'].includes(mode)) throw new TypeError('Header mode must be location, image, or text');
        this._headerMode = mode;
        return this;
    }

    async build(jid, { messageId, ...options } = {}) {
        let imageBuffer = null;
        if (this._image?.is_raw) imageBuffer = Buffer.from(this._image.base64, 'base64');
        else if (this._image) imageBuffer = Buffer.isBuffer(this._image) ? this._image : await Toolkit.fetchBuffer(this._image);
        const thumbnail = imageBuffer?.length ? await Toolkit.toJpegThumbnail(imageBuffer, 300, 300) : null;
        let header;
        if (this._data) header = this._data;
        else if (this._headerMode === 'image' && imageBuffer?.length && this.#client.waUploadToServer) {
            try {
                const prepared = await prepareWAMessageMedia({ image: imageBuffer }, { upload: this.#client.waUploadToServer });
                if (!prepared.imageMessage) throw new Error('imageMessage missing');
                header = { headerType: 4, imageMessage: { ...prepared.imageMessage, caption: [this._title, this._subtitle].filter(Boolean).join('\n') } };
            } catch {}
        }
        if (!header && this._headerMode !== 'text' && thumbnail) {
            header = {
                headerType: 6,
                locationMessage: {
                    degreesLatitude: Number.isFinite(this._latitude) ? this._latitude : 1.1305,
                    degreesLongitude: Number.isFinite(this._longitude) ? this._longitude : 104.0529,
                    name: this._title,
                    address: this._subtitle,
                    accuracyInMeters: 10,
                    jpegThumbnail: thumbnail
                }
            };
        }
        if (!header) {
            const headerText = [this._title, this._subtitle].filter(Boolean).join('\n');
            header = headerText ? { headerType: 2, text: headerText } : { headerType: 1 };
        }
        return generateWAMessageFromContent(jid, {
            ...this._extraPayload,
            buttonsMessage: {
                contentText: this._body,
                footerText: this._footer,
                ...header,
                contextInfo: this._contextInfo,
                buttons: [...this._buttons]
            }
        }, { messageId: messageId || generateMessageIDV2(), ...options });
    }

    async send(jid, { messageId, additionalNodes = [], ...options } = {}) {
        if (!this._buttons.length) throw new Error('ButtonV2 requires at least one button');
        const message = await this.build(jid, { messageId, ...options });
        await this.#client.relayMessage(message.key.remoteJid, message.message, {
            messageId: message.key.id,
            additionalNodes: nativeFlowNodes([], additionalNodes),
            ...options
        });
        return message;
    }
}

export class Carousel extends BaseBuilder {
    #client;

    constructor(client) {
        super();
        if (!client) throw new Error('Socket is required');
        this.#client = client;
        this._cards = [];
    }

    loadFrom(message) {
        const interactive = message?.interactiveMessage;
        if (!interactive) throw new Error('interactiveMessage not found');
        const { interactiveMessage, ...extra } = message;
        this._extraPayload = extra;
        this._body = interactive.body?.text || '';
        this._footer = interactive.footer?.text || '';
        this._contextInfo = interactive.contextInfo || {};
        this._cards = [...(interactive.carouselMessage?.cards || [])];
        return this;
    }

    async addCard(card) {
        const cards = Array.isArray(card) ? card : [card];
        for (const item of cards) {
            const built = item instanceof Button ? await item.toCard() : item;
            if (!built?.header?.hasMediaAttachment) throw new Error('Each carousel card must include an image or video in header');
            this._cards.push(built);
        }
        return this;
    }

    build(jid, { messageId, ...options } = {}) {
        return generateWAMessageFromContent(jid, {
            ...this._extraPayload,
            interactiveMessage: {
                header: { hasMediaAttachment: false },
                body: { text: this._body },
                footer: { text: this._footer },
                contextInfo: this._contextInfo,
                carouselMessage: { cards: this._cards }
            }
        }, { messageId: messageId || generateMessageIDV2(), ...options });
    }

    async send(jid, { messageId, additionalNodes = [], ...options } = {}) {
        const message = this.build(jid, { messageId, ...options });
        await this.#client.relayMessage(message.key.remoteJid, message.message, {
            messageId: message.key.id,
            additionalNodes: nativeFlowNodes(this._cards[0]?.nativeFlowMessage?.buttons || [], additionalNodes),
            ...options
        });
        return message;
    }
}

const CODE_KEYWORDS = new Set(('break case catch class const continue debugger default delete do else export extends false finally for function if import in instanceof let new null return super switch this throw true try typeof undefined var void while yield async await of static get set from async def elif except lambda nonlocal pass raise with yield None True and as assert global is not or').split(' '));

function tokenizeCode(code) {
    const tokens = [];
    const push = (content, type) => {
        if (!content) return;
        const last = tokens[tokens.length - 1];
        if (last?.highlightType === type) last.codeContent += content;
        else tokens.push({ codeContent: content, highlightType: type });
    };
    let index = 0;
    while (index < code.length) {
        const char = code[index];
        const rest = code.slice(index);
        let match = rest.match(/^\s+/) || rest.match(/^\/\/[^\n]*/) || rest.match(/^#[^\n]*/);
        if (match) {
            push(match[0], match[0].trimStart().startsWith('//') || match[0].trimStart().startsWith('#') ? 5 : 0);
            index += match[0].length;
            continue;
        }
        if (char === '"' || char === "'" || char === '`') {
            let end = index + 1;
            while (end < code.length) {
                if (code[end] === '\\') end += 2;
                else if (code[end] === char) { end += 1; break; }
                else end += 1;
            }
            push(code.slice(index, end), 3);
            index = end;
            continue;
        }
        match = rest.match(/^[0-9][0-9._]*/) || rest.match(/^[A-Za-z_$][A-Za-z0-9_$]*/);
        if (match) {
            const word = match[0];
            let type = /^[0-9]/.test(word) ? 4 : CODE_KEYWORDS.has(word) ? 1 : 0;
            if (!type && /^\s*\(/.test(code.slice(index + word.length))) type = 2;
            push(word, type);
            index += word.length;
            continue;
        }
        push(char, 0);
        index += 1;
    }
    const typeNames = { 0: 'DEFAULT', 1: 'KEYWORD', 2: 'METHOD', 3: 'STR', 4: 'NUMBER', 5: 'COMMENT' };
    return {
        codeBlock: tokens,
        unifiedCodeBlock: tokens.map(token => ({ content: token.codeContent, type: typeNames[token.highlightType] }))
    };
}

const layout = (name, data, extra = {}) => ({
    ...extra,
    view_model: {
        [Array.isArray(data) ? 'primitives' : 'primitive']: data,
        __typename: `GenAI${name}LayoutViewModel`
    }
});

export class AIRich extends BaseBuilder {
    #client;

    constructor(client, { dynamic = true, unsupportedTypeAlert = true } = {}) {
        super();
        if (!client) throw new Error('Socket is required');
        this.#client = client;
        this._nodes = [];
        this._idIndex = new Map();
        this._dynamic = !!dynamic;
        this._unsupportedTypeAlert = !!unsupportedTypeAlert;
        this._responseId = randomUUID();
        this._botResponseId = randomUUID();
        this._lastMessageKey = null;
    }

    loadFrom(message) {
        const root = message?.message ?? message;
        const rich = root?.botForwardedMessage?.message?.richResponseMessage
            || root?.botForwardedMessage?.richResponseMessage
            || root?.richResponseMessage;
        if (!rich) throw new Error('richResponseMessage not found');
        this._title = root?.messageContextInfo?.botMetadata?.messageDisclaimerText || '';
        this._contextInfo = structuredClone(rich.contextInfo || {});
        let sections = [];
        if (rich.unifiedResponse?.data) {
            try {
                const decoded = Buffer.isBuffer(rich.unifiedResponse.data)
                    ? rich.unifiedResponse.data.toString('utf8')
                    : Buffer.from(rich.unifiedResponse.data, 'base64').toString('utf8');
                sections = JSON.parse(decoded).sections || [];
            } catch {}
        }
        const submessages = rich.submessages || [];
        this._nodes = [];
        this._idIndex = new Map();
        for (let index = 0; index < Math.max(sections.length, submessages.length); index += 1) {
            this._nodes.push({ id: null, section: sections[index] ?? null, submessage: submessages[index] ?? null });
        }
        this._extraPayload = {};
        for (const [key, value] of Object.entries(root || {})) {
            if (!['messageContextInfo', 'botForwardedMessage', 'richResponseMessage'].includes(key)) this._extraPayload[key] = structuredClone(value);
        }
        return this;
    }

    setResponseId(id) { this._responseId = assertString(id, 'ID'); return this; }
    refreshResponseId() { this._responseId = randomUUID(); return this; }
    setBotResponseId(id) { this._botResponseId = assertString(id, 'ID'); return this; }
    refreshBotResponseId() { this._botResponseId = randomUUID(); return this; }

    createAlert(type) {
        return this._unsupportedTypeAlert ? { messageType: 2, messageText: `[ UNSUPPORTED_TYPE - ${type}]` } : undefined;
    }

    _addContent(section, submessage, { id, replace, insertAt } = {}) {
        if (replace && insertAt) throw new Error('replace and insertAt cannot be used together');
        const sections = section === undefined ? [null] : Array.isArray(section) ? section : [section];
        const submessages = submessage === undefined || submessage === null ? [] : Array.isArray(submessage) ? submessage : [submessage];
        if (id && sections.length !== 1) throw new Error('One id can only be assigned to one node');
        if (submessages.length && submessages.length !== 1 && submessages.length !== sections.length) {
            throw new Error('Section and submessage count must match');
        }
        const nodes = sections.map((item, index) => ({
            id: index === 0 ? id || null : null,
            section: item,
            submessage: submessages.length === 1 ? submessages[0] : submessages[index] ?? null
        }));
        const resolveIndex = target => {
            const [targetId, offset = 0] = Array.isArray(target) ? target : [target, 0];
            const node = this._idIndex.get(targetId);
            if (!node) throw new Error(`Item id "${targetId}" not found`);
            const index = this._nodes.indexOf(node) + offset;
            if (index < 0 || index >= this._nodes.length) throw new Error(`Target "${targetId}" is out of range`);
            return index;
        };
        if (replace) {
            if (nodes.length !== 1) throw new Error('replace only supports one node');
            const index = resolveIndex(replace);
            const old = this._nodes[index];
            if (old.id) this._idIndex.delete(old.id);
            if (!nodes[0].id) nodes[0].id = old.id;
            this._nodes.splice(index, 1, nodes[0]);
        } else if (insertAt) {
            const offset = Array.isArray(insertAt) ? insertAt[1] || 0 : 0;
            const index = resolveIndex(insertAt) + (offset < 0 ? 0 : 1);
            this._nodes.splice(index, 0, ...nodes);
        } else {
            this._nodes.push(...nodes);
        }
        for (const node of nodes) {
            if (!node.id) continue;
            if (this._idIndex.has(node.id) && this._idIndex.get(node.id) !== node) throw new Error(`Item id "${node.id}" already exists`);
            this._idIndex.set(node.id, node);
        }
        return this;
    }

    hasId(id) { return this._idIndex.has(id); }
    getIds() { return [...this._idIndex.keys()]; }
    peek(id) { return this._idIndex.get(id) || null; }
    delete(target) {
        const [id, offset = 0] = Array.isArray(target) ? target : [target, 0];
        const node = this._idIndex.get(id);
        if (!node) throw new Error(`Item id "${id}" not found`);
        const [removed] = this._nodes.splice(this._nodes.indexOf(node) + offset, 1);
        if (removed?.id) this._idIndex.delete(removed.id);
        return this;
    }

    addText(text, { hyperlink = true, citation = true, latex = true, ...options } = {}) {
        assertString(text, 'Text');
        const extracted = extractInlineEntities(text, { hyperlink, citation, latex });
        return this._addContent(
            layout('Single', {
                text: extracted.text,
                ...(extracted.inline_entities.length ? { inline_entities: extracted.inline_entities } : {}),
                __typename: 'GenAIMarkdownTextUXPrimitive'
            }),
            { messageType: 2, messageText: text },
            options
        );
    }

    addFOAText(text, options = {}) {
        assertString(text, 'Text');
        return this._addContent(layout('Single', { text, __typename: 'FOATextPrimitive' }), { messageType: 2, messageText: text }, options);
    }

    addCode(language, code, options = {}) {
        assertString(language, 'Language');
        assertString(code, 'Code');
        const meta = tokenizeCode(code);
        return this._addContent(
            layout('Single', { language, code_blocks: meta.unifiedCodeBlock, __typename: 'GenAICodeUXPrimitive' }),
            { messageType: 5, codeMetadata: { codeLanguage: language, codeBlocks: meta.codeBlock } },
            options
        );
    }

    addTable(table, { hyperlink = true, citation = true, latex = true, ...options } = {}) {
        if (!Array.isArray(table) || !table.every(row => Array.isArray(row))) throw new TypeError('Table must be a nested array');
        const width = Math.max(...table.map(row => row.length), 0);
        const normalized = table.map(row => [...row.map(cell => String(cell)), ...Array(width - row.length).fill('')]);
        const unifiedRows = normalized.map((cells, index) => {
            const markdownCells = cells.map(cell => {
                const extracted = extractInlineEntities(cell, { hyperlink, citation, latex });
                return { text: extracted.text, ...(extracted.inline_entities.length ? { inline_entities: extracted.inline_entities } : {}) };
            });
            return {
                is_header: index === 0,
                cells,
                ...(markdownCells.some(cell => cell.inline_entities?.length) ? { markdown_cells: markdownCells } : {})
            };
        });
        return this._addContent(
            layout('Single', { rows: unifiedRows, __typename: 'GenATableUXPrimitive' }),
            {
                messageType: 4,
                tableMetadata: {
                    title: '',
                    rows: normalized.map((items, index) => ({ items, ...(index === 0 ? { isHeading: true } : {}) }))
                }
            },
            options
        );
    }

    addSource(sources = [], options = {}) {
        const list = sources.length && sources.every(item => typeof item === 'string') ? [sources] : sources;
        const normalized = list.map(source => Array.isArray(source)
            ? { icon: source[0], url: source[1], title: source[2], subtitle: source[3] }
            : { icon: source.favicon ?? source.icon ?? '', url: source.url ?? '', title: source.title ?? '', subtitle: source.subtitle ?? '' });
        return this._addContent(
            layout('Single', {
                sources: normalized.map(source => ({
                    source_type: 'THIRD_PARTY',
                    source_display_name: source.title,
                    source_subtitle: source.subtitle,
                    source_url: source.url,
                    favicon: {
                        url: Toolkit.resolveMedia(this.#client, source.icon, 'image'),
                        mime_type: 'image/jpeg',
                        width: 16,
                        height: 16
                    }
                })),
                __typename: 'GenAISearchResultPrimitive'
            }),
            this.createAlert('GenAISearchResultPrimitive'),
            options
        );
    }

    addReels(items = [], options = {}) {
        const list = Array.isArray(items) ? items : [items];
        const primitives = list.map(item => ({
            reels_url: item.videoUrl ?? item.url ?? '',
            thumbnail_url: Toolkit.resolveMedia(this.#client, item.thumbnailUrl ?? item.thumbnail ?? '', 'image'),
            creator: item.username ?? item.title ?? '',
            avatar_url: Toolkit.resolveMedia(this.#client, item.profileIconUrl ?? item.profile_url ?? item.profile ?? '', 'image'),
            reels_title: item.reels_title ?? item.title ?? '',
            likes_count: item.likes_count ?? item.like ?? 0,
            shares_count: item.shares_count ?? item.share ?? 0,
            view_count: item.view_count ?? item.view ?? 0,
            reel_source: item.reel_source ?? item.source ?? 'IG',
            is_verified: !!(item.is_verified || item.verified),
            __typename: 'GenAIReelPrimitive'
        }));
        return this._addContent(
            layout('HScroll', primitives),
            {
                messageType: 9,
                contentItemsMetadata: {
                    contentType: 1,
                    itemsMetadata: list.map((item, index) => ({
                        reelItem: {
                            title: item.username ?? '',
                            profileIconUrl: primitives[index].avatar_url,
                            thumbnailUrl: primitives[index].thumbnail_url,
                            videoUrl: item.videoUrl ?? item.url ?? ''
                        }
                    }))
                }
            },
            options
        );
    }

    addImage(image, { width = 800, height = 800, status = 'READY', update_text, resolveUrl = false, primitive = 'grid', sourceUrl = null, ...options } = {}) {
        const list = (Array.isArray(image) ? image : [image]).filter(item => item !== undefined && item !== null && item !== '');
        const urls = list.map(item => Toolkit.resolveMedia(this.#client, item, 'image', { resolveUrl }));
        const submessage = {
            messageType: 1,
            gridImageMetadata: {
                gridImageUrl: { imagePreviewUrl: urls[0] },
                imageUrls: urls.map(url => ({ imagePreviewUrl: url, imageHighResUrl: url, sourceUrl }))
            }
        };
        if (primitive === 'imagine' || status !== 'READY' || !urls.length) {
            const sections = (urls.length ? urls : [undefined]).map(url => layout('Single', {
                media: { url, mime_type: 'image/jpeg', width, height },
                imagine_type: 'IMAGE',
                status: { status, update_text },
                __typename: 'GenAIImaginePrimitive'
            }));
            return this._addContent(sections, submessage, options);
        }
        const section = layout('Single', {
            image_urls: urls.map(url => ({
                image_preview_url: url,
                image_high_res_url: url,
                source_url: sourceUrl
            })),
            __typename: 'GenAIGridImageUXPrimitive'
        });
        return this._addContent(section, submessage, options);
    }

    addVideo(video, { status = 'READY', estimatedTime, ...options } = {}) {
        const list = Array.isArray(video) ? video : [video];
        const sections = list.map(item => {
            const object = isPlainObject(item) ? item : { url: item };
            return layout('Single', {
                media: {
                    url: Toolkit.resolveMedia(this.#client, object.url ?? '', 'video'),
                    mime_type: object.mime_type ?? 'video/mp4',
                    file_length: object.file_length ?? 0,
                    duration: object.duration ?? 0
                },
                imagine_type: 'ANIMATE',
                status: {
                    status,
                    estimated_completion_time: estimatedTime != null ? Math.floor((Date.now() + estimatedTime) / 1000) : undefined
                },
                thumbnail: { raw_media: object.thumbnail ? Toolkit.resolveMedia(this.#client, object.thumbnail, 'image', { result: 'base64', resize: true }) : null },
                __typename: 'GenAIImaginePrimitive'
            });
        });
        return this._addContent(sections, this.createAlert('GenAIImaginePrimitive (ANIMATE)'), options);
    }

    addProduct(data = {}, options = {}) {
        const list = Array.isArray(data) ? data : [data];
        const products = list.map(item => ({
            title: item.title,
            brand: item.brand,
            price: item.price,
            sale_price: item.sale_price,
            product_url: item.product_url ?? item.url,
            image: { url: Toolkit.resolveMedia(this.#client, item.image_url ?? item.image, 'image') },
            additional_images: [{ url: Toolkit.resolveMedia(this.#client, item.icon_url ?? item.icon, 'image') }],
            __typename: 'GenAIProductItemCardPrimitive'
        }));
        return this._addContent(
            layout(Array.isArray(data) ? 'HScroll' : 'Single', Array.isArray(data) ? products : products[0]),
            this.createAlert('GenAIProductItemCardPrimitive'),
            options
        );
    }

    addPost(data = {}, options = {}) {
        const list = Array.isArray(data) ? data : [data];
        const posts = list.map(post => ({
            title: post.title ?? '',
            subtitle: post.subtitle ?? '',
            username: post.username ?? '',
            profile_picture_url: Toolkit.resolveMedia(this.#client, post.profile_picture_url ?? post.profile_url ?? post.profile ?? '', 'image'),
            is_verified: !!(post.is_verified || post.verified),
            thumbnail_url: Toolkit.resolveMedia(this.#client, post.thumbnail_url ?? post.thumbnail ?? '', 'image'),
            post_caption: post.post_caption ?? post.caption ?? '',
            likes_count: post.likes_count ?? post.like ?? 0,
            comments_count: post.comments_count ?? post.comment ?? 0,
            shares_count: post.shares_count ?? post.share ?? 0,
            post_url: post.post_url ?? post.url ?? '',
            post_deeplink: post.post_deeplink ?? post.deeplink ?? '',
            source_app: post.source_app || post.source || 'INSTAGRAM',
            footer_label: post.footer_label ?? post.footer ?? '',
            footer_icon: Toolkit.resolveMedia(this.#client, post.footer_icon ?? post.icon ?? '', 'image'),
            is_carousel: list.length > 1,
            orientation: post.orientation ?? 'LANDSCAPE',
            post_type: post.post_type ?? 'VIDEO',
            __typename: 'GenAIPostPrimitive'
        }));
        return this._addContent(layout('HScroll', posts), this.createAlert('GenAIPostPrimitive'), options);
    }

    addMetadata(text, options = {}) {
        assertString(text, 'Text');
        return this._addContent(layout('Single', { text, __typename: 'GenAIMetadataTextPrimitive' }), { messageType: 2, messageText: text }, options);
    }

    addTip(text, options = {}) {
        assertString(text, 'Text');
        return this._addContent(layout('Single', { text: 'ⓘ ' + text, __typename: 'GenAIMetadataTextPrimitive' }), { messageType: 2, messageText: text }, options);
    }

    addWidget(data, { layout: layoutName, ...options } = {}) {
        const list = Array.isArray(data) ? data : [data];
        const widgets = list.map(item => ({
            __typename: 'GenAI3PExtWidgetPrimitive',
            header: { __typename: 'GenAI3PExtWidgetStandardHeader', title: item.title ?? '', ...(item.header || {}) },
            body: {
                __typename: 'GenAI3PExtCalendarEventList',
                sections: item.sections ?? [],
                ctas: (item.actions ?? []).map(action => ({
                    __typename: 'GenAI3PExtWidgetCTA',
                    label: action.label ?? '',
                    state: action.state ?? 'PENDING',
                    kind: action.kind ?? 'OTHER',
                    tool_call_id: action.tool_call_id ?? action.id ?? '',
                    ...(action.toast ? { toast: { __typename: 'GenAI3PExtWidgetToast', label: action.toast.label ?? action.label ?? '' } } : {})
                })),
                ...(item.body || {})
            }
        }));
        return this._addContent(
            layout(layoutName ?? (Array.isArray(data) ? 'HScroll' : 'Single'), Array.isArray(data) ? widgets : widgets[0]),
            this.createAlert('GenAI3PExtWidgetStandardHeader'),
            options
        );
    }

    addFooterAction(data, { layout: layoutName, ...options } = {}) {
        const list = Array.isArray(data) ? data : [data];
        const actions = list.map(item => ({
            __typename: 'GenAIFooterActionPrimitive',
            cta_text: item.text ?? item.cta_text ?? '',
            cta_type: item.type ?? item.cta_type ?? 'OPEN_URL',
            cta_url: item.url ?? item.cta_url ?? ''
        }));
        return this._addContent(
            layout(layoutName ?? (Array.isArray(data) ? 'HScroll' : 'Single'), Array.isArray(data) ? actions : actions[0]),
            this.createAlert('GenAIFooterActionPrimitive'),
            options
        );
    }

    addSuggest(suggestion, { scroll = true, layout: layoutName, ...options } = {}) {
        const list = Array.isArray(suggestion) ? suggestion : [suggestion];
        const primitives = list.map(text => ({
            prompt_text: text,
            prompt_type: 'SUGGESTED_PROMPT',
            __typename: 'GenAIFollowUpSuggestionPillPrimitive'
        }));
        const name = layoutName ?? (primitives.length === 1 ? 'Single' : scroll ? 'HScroll' : 'ActionRow');
        return this._addContent(
            layout(name, name === 'Single' ? primitives[0] : primitives, { __typename: 'GenAIUnifiedResponseSection' }),
            this.createAlert('GenAIFollowUpSuggestionPillPrimitive'),
            options
        );
    }

    addSection(section, options = {}) { return this._addContent(section, undefined, options); }
    addSubmessage(submessage, options = {}) { return this._addContent(undefined, submessage, options); }

    get _sections() { return this._nodes.filter(node => node.section !== null).map(node => node.section); }
    get _submessages() { return this._nodes.filter(node => node.submessage !== null).map(node => node.submessage); }
    get sections() { return this._sections; }
    get items() {
        return this._sections.flatMap(section => {
            const viewModel = section?.view_model;
            if (Array.isArray(viewModel?.primitives)) return viewModel.primitives;
            return viewModel?.primitive ? [viewModel.primitive] : [];
        });
    }

    async build(jid, options = {}) {
        const {
            forwarded = true,
            notification = false,
            includesUnifiedResponse = true,
            includesSubmessages = true,
            quoted,
            quotedParticipant,
            messageId,
            ...rest
        } = options;
        const sections = await waitAllPromises(this._sections);
        if (this._footer) sections.push(layout('Single', { text: this._footer, __typename: 'GenAIMetadataTextPrimitive' }));
        if (this._dynamic) {
            this.refreshResponseId();
            this.refreshBotResponseId();
        }
        const contextInfo = {
            ...(forwarded ? {
                forwardingScore: 1,
                isForwarded: true,
                forwardedAiBotMessageInfo: { botJid: '867051314767696@bot' },
                forwardOrigin: 4,
                botMessageSharingInfo: {
                    botEntryPointOrigin: 1,
                    forwardScore: 1
                }
            } : {}),
            ...(quoted ? {
                stanzaId: quoted?.key?.id || quoted?.id,
                participant: quotedParticipant || quoted?.key?.participant || quoted?.participant || quoted?.key?.remoteJid,
                quotedType: 0,
                quotedMessage: quoted.message ?? quoted
            } : {}),
            ...this._contextInfo
        };
        return generateWAMessageFromContent(jid, {
            messageContextInfo: {
                deviceListMetadata: {},
                deviceListMetadataVersion: 2,
                messageSecret: randomBytes(32),
                botMetadata: {
                    messageDisclaimerText: this._title,
                    ...(notification ? {
                        sessionTransparencyMetadata: {
                            disclaimerText: this._subtitle || 'ReyCodeBaileys',
                            hcaId: `hca_${Date.now()}`,
                            sessionTransparencyType: 1
                        }
                    } : {}),
                    botResponseId: this._botResponseId
                }
            },
            ...this._extraPayload,
            botForwardedMessage: {
                message: {
                    richResponseMessage: {
                        messageType: 1,
                        submessages: includesSubmessages ? await waitAllPromises(this._submessages) : [],
                        unifiedResponse: {
                            data: includesUnifiedResponse
                                ? Buffer.from(Toolkit.stringifyEscaped({ response_id: this._responseId, sections })).toString('base64')
                                : ''
                        },
                        contextInfo
                    }
                }
            }
        }, { messageId: messageId || generateMessageIDV2(), ...rest });
    }

    async buildEdit(targetJid, targetId, { msg, messageId, ...options } = {}) {
        const built = msg || (await this.build(targetJid, options)).message;
        const { messageContextInfo, ...editedMessage } = built;
        return generateWAMessageFromContent(targetJid, {
            protocolMessage: {
                key: { remoteJid: targetJid, fromMe: true, id: targetId },
                type: 14,
                timestampMs: Date.now(),
                editedMessage
            }
        }, { messageId: messageId || generateMessageIDV2(), ...options });
    }

    async sendEdit(jid, id, { msg, messageId, additionalNodes = [], ...options } = {}) {
        const targetJid = jid ?? this._lastMessageKey?.remoteJid;
        const targetId = id ?? this._lastMessageKey?.id;
        if (!targetJid) throw new Error('JID is required');
        if (!targetId) throw new Error('Message id is required');
        const edit = await this.buildEdit(targetJid, targetId, { msg, messageId, ...options });
        await this.#client.relayMessage(targetJid, edit.message, { messageId: edit.key.id, additionalNodes });
        return edit;
    }

    async send(jid, options = {}) {
        const { bypassDownload = false, additionalNodes = [], ...buildOptions } = options;
        const message = await this.build(jid, buildOptions);
        await this.#client.relayMessage(message.key.remoteJid, message.message, {
            messageId: message.key.id,
            additionalNodes
        });
        if (buildOptions.includesUnifiedResponse !== false && bypassDownload) {
            await this.sendEdit(jid, message.key.id, { msg: message.message });
        }
        this._lastMessageKey = message.key;
        return message;
    }

    static tokenizer(code) { return tokenizeCode(code); }
}

export const MessageBuilder = { VERSION: MessageBuilderVersion, Button, ButtonV2, Carousel, AIRich, Toolkit };
