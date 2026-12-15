import { DEFAULT_CONNECTION_CONFIG } from '../Defaults/index.js';
import { makeCommunitiesSocket } from './communities.js';
import { makeInteropSocket } from './interop.js';
import { makePrivacySocket } from './privacy.js';
import { makeGraphQLSocket } from './graphql.js';
import { makeMessageBuilderSocket } from './message-builder.js';
import { makePasskeySocket } from './passkey.js';
import { makeVoiceChatSocket } from './voicechat.js';
// export the last socket layer
const makeWASocket = (config) => {
    const newConfig = {
        ...DEFAULT_CONNECTION_CONFIG,
        ...config
    };
    const communities = makeCommunitiesSocket(newConfig);
    const interop = makeInteropSocket(communities);
    const privacy = makePrivacySocket(interop);
    const graphql = makeGraphQLSocket(privacy);
    const passkey = makePasskeySocket(graphql);
    const voiceChat = makeVoiceChatSocket(passkey);
    return makeMessageBuilderSocket(voiceChat);
};
export default makeWASocket;
