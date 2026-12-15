import { randomBytes } from 'crypto';

// Group voice chat (obrolan suara grup) signalling.
//
// WhatsApp voice chats are lightweight group calls: the creator sends a
// <call> stanza carrying an <offer> with group-jid + joinable + lightweight
// attributes, and members join from the bar shown above the group chat.
// This layer only sends that signalling stanza. Baileys has no WebRTC call
// engine, so the bot itself cannot carry audio and WhatsApp may still
// reject the offer; starting the voice chat from the WhatsApp app remains
// the reliable path.

export const buildGroupVoiceChatStanza = (groupJid, creatorJid, callId, stanzaId) => ({
    tag: 'call',
    attrs: { to: groupJid, id: stanzaId },
    content: [
        {
            tag: 'offer',
            attrs: {
                'call-id': callId,
                'call-creator': creatorJid,
                'group-jid': groupJid,
                joinable: '1',
                lightweight: '1'
            },
            content: [
                { tag: 'audio', attrs: { enc: 'opus', rate: '16000' } },
                { tag: 'audio', attrs: { enc: 'opus', rate: '8000' } },
                { tag: 'net', attrs: { medium: '3' } },
                { tag: 'capability', attrs: { ver: '1' }, content: Buffer.from([1, 4, 255, 131, 207, 4]) },
                { tag: 'encopt', attrs: { keygen: '2' } }
            ]
        }
    ]
});

export const buildGroupVoiceChatTerminateStanza = (groupJid, creatorJid, callId, stanzaId) => ({
    tag: 'call',
    attrs: { to: groupJid, id: stanzaId },
    content: [
        {
            tag: 'terminate',
            attrs: { 'call-id': callId, 'call-creator': creatorJid, reason: 'user_ended' }
        }
    ]
});

/**
 * Adds group voice chat methods to a socket.
 * Requires `sendNode` and `user` on the input socket.
 */
export const makeVoiceChatSocket = sock => {
    const activeVoiceChats = new Map();

    const creatorJid = () => sock.user?.lid || sock.user?.id;

    const startGroupVoiceChat = async groupJid => {
        if (!groupJid?.endsWith('@g.us')) throw new Error('startGroupVoiceChat requires a group JID');
        const creator = creatorJid();
        if (!creator) throw new Error('Socket is not connected yet');
        if (typeof sock.sendNode !== 'function') throw new Error('sendNode is not available on this socket');
        const callId = randomBytes(16).toString('hex').toUpperCase();
        const stanzaId = randomBytes(8).toString('hex');
        await sock.sendNode(buildGroupVoiceChatStanza(groupJid, creator, callId, stanzaId));
        activeVoiceChats.set(groupJid, callId);
        return callId;
    };

    const stopGroupVoiceChat = async groupJid => {
        const callId = activeVoiceChats.get(groupJid);
        if (!callId) return false;
        const creator = creatorJid();
        if (!creator) throw new Error('Socket is not connected yet');
        if (typeof sock.sendNode !== 'function') throw new Error('sendNode is not available on this socket');
        const stanzaId = randomBytes(8).toString('hex');
        await sock.sendNode(buildGroupVoiceChatTerminateStanza(groupJid, creator, callId, stanzaId));
        activeVoiceChats.delete(groupJid);
        return true;
    };

    return {
        ...sock,
        startGroupVoiceChat,
        stopGroupVoiceChat,
        buildGroupVoiceChatStanza,
        buildGroupVoiceChatTerminateStanza
    };
};
