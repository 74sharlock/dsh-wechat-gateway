/** 入站图片：从微信消息里下载图片 → 落盘 bot 工作目录的 inbox → 组装成可注入的图片块。 */
import { mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

import type { ChatInboundImage } from "../chatbot.js";
import { downloadInboundImage, extForMediaType, sniffImageMediaType } from "../weixin-inbound-media.js";
import type { WechatBridge } from "./bridge.js";
import { WeixinMessage, extractInboundImages } from "./protocol.js";

/**
 * 下载入站图片并落盘。
 *
 * 落盘而不是只在内存里传：一是图片要能进上下文供模型读取，二是出问题时用户能在
 * inbox 里找到原图。任何一张下载失败只跳过那一张，不要连累整条消息。
 */
export async function collectInboundImages(
  this: WechatBridge,
  msg: WeixinMessage,
  chatConfig: { workDir: string }
): Promise<ChatInboundImage[]> {
  const inbound: ChatInboundImage[] = [];
  for (const item of extractInboundImages(msg)) {
    const img = item.image_item ?? {};
    const got = await downloadInboundImage({
      encryptQueryParam: img.media?.encrypt_query_param,
      aesKeyBase64: img.media?.aes_key,
      aesKeyHex: img.aeskey,
      fullUrl: img.media?.full_url,
    });
    if (!got.ok || !got.buffer) {
      this.logWarn(`入站图片下载失败：${got.code ?? "?"}`);
      continue;
    }
    try {
      const mediaType = sniffImageMediaType(got.buffer);
      const dir = join(chatConfig.workDir, "inbox");
      await mkdir(dir, { recursive: true });
      const file = join(dir, `wechat-${Date.now()}-${inbound.length}${extForMediaType(mediaType)}`);
      await writeFile(file, got.buffer);
      inbound.push({
        mediaType,
        data: got.buffer.toString("base64"),
        name: basename(file),
        localPath: file,
      });
      this.log(`入站图片已保存（${got.plainBytes ?? got.buffer.length} 字节）`);
    } catch {
      this.logWarn("入站图片落盘失败");
    }
  }
  return inbound;
}
