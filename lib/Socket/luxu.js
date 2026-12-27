import { proto } from '../../WAProto/index.js'
import * as Utils from '../Utils/index.js'
import crypto from 'crypto'

export default class imup {
    constructor(utils, waUploadToServer, relayMessageFn) {
        this.utils = utils
        this.relayMessage = relayMessageFn
        this.waUploadToServer = waUploadToServer
    }

    detectType(content) {
        if (!content || typeof content !== 'object') return null
        if (content.requestPaymentMessage) return 'PAYMENT'
        if (content.productMessage) return 'PRODUCT'
        if (content.albumMessage || content.album) return 'ALBUM'
        if (content.eventMessage) return 'EVENT'
        if (content.imagePoll) return 'IMAGE_POLL'
        if (content.pollResultMessage) return 'POLL_RESULT'
        if (content.orderMessage) return 'ORDER'
        if (content.groupStatus) return 'GROUP_STATUS'
        if (content.groupLabel) return 'GROUP_LABEL'
        return null
    }

    async handlePayment(content, quoted) {
        const data = content.requestPaymentMessage
        let notes = {}

        if (data.sticker?.stickerMessage) {
            notes = {
                stickerMessage: {
                   ...data.sticker.stickerMessage,
                    contextInfo: {
                        stanzaId: quoted?.key?.id,
                        participant: quoted?.key?.participant || content.sender,
                        quotedMessage: quoted?.message
                    }
                }
            }
        } else if (data.note) {
            notes = {
                extendedTextMessage: {
                    text: data.note,
                    contextInfo: {
                        stanzaId: quoted?.key?.id,
                        participant: quoted?.key?.participant || content.sender,
                        quotedMessage: quoted?.message
                    }
                }
            }
        }

        return {
            requestPaymentMessage: proto.Message.RequestPaymentMessage.fromObject({
                expiryTimestamp: data.expiryTimestamp ?? data.expiry ?? 0,
                amount1000: data.amount1000 ?? Math.round(Number(data.amount || 0) * 1000),
                currencyCodeIso4217: data.currency || "IDR",
                requestFrom: data.from || "0@s.whatsapp.net",
                noteMessage: notes,
                background: data.background?? {
                    id: "DEFAULT",
                    placeholderArgb: 0xFFF0F0F0
                }
            })
        }
    }

    async handleProduct(content, jid, quoted) {
        const {
            title,
            description,
            thumbnail,
            productId,
            retailerId,
            url,
            body = "",
            footer = "",
            buttons = [],
            priceAmount1000 = null,
            currencyCode = "IDR"
        } = content.productMessage

        let productImage

        if (Buffer.isBuffer(thumbnail)) {
            const { imageMessage } = await this.utils.generateWAMessageContent(
                { image: thumbnail },
                { upload: this.waUploadToServer }
            )
            productImage = imageMessage
        } else if (typeof thumbnail === 'object' && thumbnail.url) {
            const { imageMessage } = await this.utils.generateWAMessageContent(
                { image: { url: thumbnail.url } },
                { upload: this.waUploadToServer }
            )
            productImage = imageMessage
        }

        return {
            viewOnceMessage: {
                message: {
                    interactiveMessage: {
                        body: { text: body },
                        footer: { text: footer },
                        header: {
                            title,
                            hasMediaAttachment: true,
                            productMessage: {
                                product: {
                                    productImage,
                                    productId,
                                    title,
                                    description,
                                    currencyCode,
                                    priceAmount1000,
                                    retailerId,
                                    url,
                                    productImageCount: 1
                                },
                                businessOwnerJid: "0@s.whatsapp.net"
                            }
                        },
                        nativeFlowMessage: { buttons }
                    }
                }
            }
        }
    }

    async handleAlbum(content, jid, quoted) {
        const raw = content.album ?? content.albumMessage
        const array = Array.isArray(raw) ? raw : (raw?.items || raw?.media || [])
        if (!array.length) {
            throw new Error('album must have at least one image or video')
        }
        const normalize = (entry) => {
            if (!entry || typeof entry !== 'object') return entry
            const out = { ...entry }
            for (const kind of ['image', 'video']) {
                if (typeof out[kind] === 'string') out[kind] = { url: out[kind] }
            }
            if (out.caption && !out.image?.caption && !out.video?.caption) {
                if (out.image && typeof out.image === 'object' && !Buffer.isBuffer(out.image)) out.image = { ...out.image, caption: out.caption }
                if (out.video && typeof out.video === 'object' && !Buffer.isBuffer(out.video)) out.video = { ...out.video, caption: out.caption }
            }
            delete out.caption
            return out
        }
        const items = array.map(normalize)
        const album = await this.utils.generateWAMessageFromContent(jid, {
            messageContextInfo: {
                messageSecret: crypto.randomBytes(32),
            },
            albumMessage: {
                expectedImageCount: items.filter((a) => a && 'image' in a).length,
                expectedVideoCount: items.filter((a) => a && 'video' in a).length,
            },
        }, { quoted })
        await this.relayMessage(jid, album.message, {
            messageId: album.key.id,
        })
        for (const item of items) {
            const child = await this.utils.generateWAMessage(jid, {
                ...item,
                albumParentKey: album.key,
            }, {
                upload: this.waUploadToServer,
            })
            await this.relayMessage(jid, child.message, {
                messageId: child.key.id,
            })
        }
        return album
    }

    async handleImagePoll(content, jid, quoted) {
        const data = content.imagePoll || {}
        const options = Array.isArray(data.options) ? data.options : []
        if (options.length < 2) {
            throw new Error('imagePoll must have at least two options')
        }
        const preparedOptions = []
        for (const option of options) {
            const name = option?.name || option?.optionName
            if (!name || !option?.image) {
                throw new Error('imagePoll options must have name and image')
            }
            const image = typeof option.image === 'string' ? { url: option.image } : option.image
            const prepared = await this.utils.prepareWAMessageMedia({ image }, {
                upload: this.waUploadToServer,
            })
            if (!prepared?.imageMessage?.fileSha256) {
                throw new Error('imagePoll option image upload failed')
            }
            preparedOptions.push({
                name,
                imageMessage: prepared.imageMessage,
                optionHash: this.utils.hashImagePollOption(name, prepared.imageMessage.fileSha256),
            })
        }
        const parent = await this.utils.generateWAMessageFromContent(jid, {
            messageContextInfo: {
                messageSecret: data.messageSecret || crypto.randomBytes(32),
            },
            pollCreationMessageV3: {
                name: data.name,
                selectableOptionsCount: data.selectableCount ?? 1,
                pollContentType: proto.Message.PollContentType.IMAGE,
                options: preparedOptions.map(({ name, optionHash }) => ({ optionName: name, optionHash })),
                ...(data.endTime ? { endTime: data.endTime } : {}),
                ...(data.hideParticipantName !== undefined ? { hideParticipantName: !!data.hideParticipantName } : {}),
                ...(data.allowAddOption !== undefined ? { allowAddOption: !!data.allowAddOption } : {}),
            },
        }, { quoted })
        for (const [index, option] of preparedOptions.entries()) {
            const child = await this.utils.generateWAMessageFromContent(jid, {
                messageContextInfo: {
                    messageAssociation: {
                        associationType: proto.MessageAssociation.AssociationType.MEDIA_POLL,
                        parentMessageKey: parent.key,
                        messageIndex: index,
                    },
                },
                pollCreationOptionImageMessage: {
                    message: {
                        imageMessage: {
                            ...option.imageMessage,
                            caption: option.name,
                        },
                    },
                },
            }, {})
            await this.relayMessage(jid, child.message, {
                messageId: child.key.id,
            })
        }
        await this.relayMessage(jid, parent.message, {
            messageId: parent.key.id,
        })
        return parent
    }

    async handleEvent(content, jid, quoted) {
        const eventData = content.eventMessage

        const msg = await this.utils.generateWAMessageFromContent(jid, {
            viewOnceMessage: {
                message: {
                    messageContextInfo: {
                        deviceListMetadata: {},
                        deviceListMetadataVersion: 2,
                        messageSecret: crypto.randomBytes(32),
                        supportPayload: JSON.stringify({
                            version: 2,
                            is_ai_message: true,
                            should_show_system_message: true,
                            ticket_id: crypto.randomBytes(16).toString('hex')
                        })
                    },
                    eventMessage: {
                        contextInfo: {
                            mentionedJid: [jid],
                            participant: jid,
                            remoteJid: "status@broadcast",
                            forwardedNewsletterMessageInfo: {
                                newsletterName: "PouCode",
                                newsletterJid: "120363421563597486@newsletter",
                                serverMessageId: 1
                            }
                        },
                        isCanceled: eventData.isCanceled || false,
                        name: eventData.name,
                        description: eventData.description,
                        location: eventData.location || {
                            degreesLatitude: 0,
                            degreesLongitude: 0,
                            name: "Location"
                        },
                        joinLink: eventData.joinLink || '',
                        startTime: typeof eventData.startTime === 'string'? parseInt(eventData.startTime) : eventData.startTime || Date.now(),
                        endTime: typeof eventData.endTime === 'string'? parseInt(eventData.endTime) : eventData.endTime || Date.now() + 3600000,
                        extraGuestsAllowed: eventData.extraGuestsAllowed!== false
                    }
                }
            }
        }, { quoted })

        await this.relayMessage(jid, msg.message, {
            messageId: msg.key.id
        })
        return msg
    }

    async handlePollResult(content, jid, quoted) {
        const pollData = content.pollResultMessage
        const msg = await this.utils.generateWAMessageFromContent(jid, {
            pollResultSnapshotMessage: {
                name: pollData.name,
                pollVotes: pollData.pollVotes.map(vote => ({
                    optionName: vote.optionName,
                    optionVoteCount: typeof vote.optionVoteCount === 'number'
                       ? vote.optionVoteCount.toString()
                        : vote.optionVoteCount
                })),
                contextInfo: {
                    isForwarded: true,
                    forwardingScore: 1,
                    forwardedNewsletterMessageInfo: {
                        newsletterName: pollData.newsletter.newsletterName || "120363399602691477@newsletter",
                        newsletterJid: pollData.newsletter.newsletterJid || "Newsletter",
                        serverMessageId: 1000,
                        contentType: "UPDATE"
                    }
                }
            }
        }, {
            userJid: this.utils.generateMessageID().split('@')[0] + '@s.whatsapp.net',
            quoted
        })

        await this.relayMessage(jid, msg.message, {
            messageId: msg.key.id
        })

        return msg
    }

    async handleOrderMessage(content, jid, quoted) {
        const orderData = content.orderMessage

        const Haha = await this.utils.generateWAMessageFromContent(jid, {
            orderMessage: {
                orderId: orderData.orderId || ("POUCODE" + Date.now()),
                thumbnail: orderData.thumbnail || null,
                itemCount: orderData.itemCount || 0,
                status: "ACCEPTED",
                surface: "CATALOG",
                message: orderData.message,
                orderTitle: orderData.orderTitle,
                sellerJid: "0@whatsapp.net",
                token: orderData.token || "POUCODE_EXAMPLE_TOKEN",
                totalAmount1000: orderData.totalAmount1000 || 0,
                totalCurrencyCode: orderData.totalCurrencyCode || "IDR",
                messageVersion: 2
            }
        }, { quoted: quoted })

        await this.relayMessage(jid, Haha.message, {})
        return Haha
    }

    async handleGroupStory(content, jid, quoted) {
        const storyData = content.groupStatus
        let messageContent

        if (storyData.message) {
            messageContent = storyData
        } else {
            if (typeof this.utils?.generateWAMessageContent === "function") {
                messageContent = await this.utils.generateWAMessageContent(storyData, {
                    upload: this.waUploadToServer
                })
            } else {
                messageContent = await Utils.generateWAMessageContent(storyData, {
                    upload: this.waUploadToServer
                })
            }
        }

        let msg = {
            message: {
                groupStatusMessageV2: {
                    message: messageContent.message || messageContent
                }
            }
        }

        return await this.relayMessage(jid, msg.message, {
            messageId: this.utils.generateMessageID()
        })
    }

    async handleGbLabel(content, jid) {
        const x = content.groupLabel
        if (!jid.endsWith('@g.us')) {
            throw new Error('group required!')
        }

        const msg = await this.utils.generateWAMessageFromContent(jid, {
            protocolMessage: {
                type: "GROUP_MEMBER_LABEL_CHANGE",
                memberLabel: {
                    label: String(x.labelText || x.label || '').slice(0, 30),
                    labelTimestamp: Math.floor(Date.now() / 1000),
                    showAdminBadge: x.showAdminBadge !== false
                }
            }
        }, {})

        await this.relayMessage(jid, msg.message, {
            additionalNodes: [
                {
                    tag: 'meta',
                    attrs: {
                        tag_reason: 'user_update',
                        appdata: 'member_tag'
                    },
                    content: undefined
                }
            ]
        })
    }
}
