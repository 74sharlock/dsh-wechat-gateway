/** 构造 sendmessage 的 media item：语音/图片/视频/文件四种形态。 */
import { basename } from "node:path";

import { MESSAGE_ITEM_TYPE } from "./types.js";

export function buildMediaItem(params: {
  isVoice: boolean;
  isImage: boolean;
  isVideo: boolean;
  media: { encrypt_query_param: string; aes_key: string; encrypt_type: number };
  cipherSize: number;
  rawSize: number;
  filePath: string;
  voicePlaytimeMs?: number;
}): Record<string, unknown> {
  const { isVoice, isImage, isVideo, media, cipherSize, rawSize, filePath, voicePlaytimeMs } = params;
  return isVoice    ? {
        type: MESSAGE_ITEM_TYPE.VOICE,
        // encode_type 取值：1=pcm 2=adpcm 3=feature 4=speex 5=amr 6=silk 7=mp3 8=ogg-speex
        // 本通道发的是 SILK，必须填 6；填 4(speex) 时客户端不报错但会静默丢弃。
        //
        // ⚠️ 平台限制：即使 encode_type=6、采样率 16k/24k 都试过，服务端返回
        // message_id 正常，但客户端始终不渲染语音条。判定为平台未开放 bot 发语音条；
        // 代码保留，等平台放开即可直接启用。
        voice_item: {
          media,
          encode_type: 6,
          bits_per_sample: 16,
          sample_rate: 16000,
          playtime: Math.max(1000, Math.round(voicePlaytimeMs ?? 0)),
        },
      }
    : isImage
      ? {
          type: MESSAGE_ITEM_TYPE.IMAGE,
          image_item: { media, mid_size: cipherSize },
        }
      : isVideo
        ? {
            type: MESSAGE_ITEM_TYPE.VIDEO,
            video_item: { media, video_size: cipherSize },
          }
        : {
            type: MESSAGE_ITEM_TYPE.FILE,
            file_item: { media, file_name: basename(filePath), len: String(rawSize) },
          };

}
