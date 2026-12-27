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

export const makeVoiceChatSocket = sock => {
    const activeCalls = new Map();
    let callManager;
    let callManagerPromise;

    const getCallManager = async () => {
        if (callManager) return callManager;
        if (!callManagerPromise) {
            callManagerPromise = (async () => {
                let voip;
                try {
                    voip = await import('baileys-voip');
                }
                catch {
                    throw new Error('baileys-voip belum terpasang. Install baileys-voip + node-datachannel untuk voice chat grup.');
                }
                if (typeof voip.createCallManager !== 'function') {
                    throw new Error('baileys-voip tidak menyediakan createCallManager');
                }
                callManager = voip.createCallManager(sock);
                return callManager;
            })().catch(err => {
                callManagerPromise = undefined;
                throw err;
            });
        }
        return callManagerPromise;
    };

    const startGroupVoiceChat = async (groupJid, options = {}) => {
        if (!groupJid?.endsWith('@g.us')) throw new Error('startGroupVoiceChat requires a group JID');
        const existing = activeCalls.get(groupJid);
        if (existing) return existing;
        const calls = await getCallManager();
        const call = await calls.placeGroupCall(groupJid, options);
        activeCalls.set(groupJid, call);
        const cleanup = () => {
            if (activeCalls.get(groupJid) === call) activeCalls.delete(groupJid);
        };
        if (typeof call?.on === 'function') {
            call.on('ended', cleanup);
            call.on('close', cleanup);
        }
        if (options.muted !== false) {
            try {
                if (typeof call?.setMuted === 'function') await call.setMuted(true);
                else if (typeof call?.mute === 'function') await call.mute(true);
            }
            catch {}
        }
        return call;
    };

    const stopGroupVoiceChat = async groupJid => {
        const call = activeCalls.get(groupJid);
        if (!call) return false;
        activeCalls.delete(groupJid);
        if (typeof call.hangup === 'function') await call.hangup();
        else if (typeof call.destroy === 'function') await call.destroy();
        return true;
    };

    const setGroupVoiceChatMuted = async (groupJid, muted = true) => {
        const call = activeCalls.get(groupJid);
        if (!call) return false;
        if (typeof call.setMuted === 'function') await call.setMuted(muted);
        else if (typeof call.mute === 'function') await call.mute(muted);
        else return false;
        return true;
    };

    const getGroupVoiceChat = groupJid => activeCalls.get(groupJid);

    return {
        ...sock,
        startGroupVoiceChat,
        joinGroupVoiceChat: startGroupVoiceChat,
        stopGroupVoiceChat,
        setGroupVoiceChatMuted,
        getGroupVoiceChat,
        getCallManager,
        buildGroupVoiceChatStanza,
        buildGroupVoiceChatTerminateStanza
    };
};
