// 附件图标与草稿构建：Composer 附件区用（与文件浏览器的图标语义略有差异，故独立成类）。

import type { FileAttachment } from '../../types/Models.ts';
import type { ImageAttachment } from './ChatMessageQueue.ts';
import type { IconName } from '../kit/Icon.tsx';
import type { ChatAttachmentKind } from '@attestkern/app-contracts';

/** 本地草稿附件（含预览 URL，仅前端使用）。 */
export interface AttachmentDraft extends FileAttachment {
  id: string;
  kind: ChatAttachmentKind;
  previewUrl?: string;
  size?: number;
}

/** 服务端 attach.read 返回的单个文件。 */
export interface RemoteFile {
  name: string;
  mediaType: string;
  data: string;
  kind: string;
  size: number;
}

/** 附件图标解析器（文件类附件展示用）。 */
export class AttachmentIcon {
  /**
   * 按媒体类型给**自研线性图标名**。
   *
   * 为什么不返回 emoji（曾有 `of()` 方法，2026-10-07 删除）：emoji 不跟随 `currentColor`
   * （hover / 选中态无法与文字同色）、字形随系统字体变、尺寸与基线不受控。
   * 口径由 `web/test/iconPolicy.test.ts` 机械把守。
   * @param mediaType 媒体类型（MIME）
   * @returns 图标名（喂给 models/Icon.js 的 `icon()`）
   */
  public static iconName(mediaType: string): IconName {
    const t = (mediaType || '').toLowerCase();
    if (t.startsWith('video/')) return 'video';
    if (t.startsWith('audio/')) return 'audio';
    if (t.startsWith('image/')) return 'image';
    if (t.includes('pdf')) return 'book';
    if (t.includes('zip') || t.includes('tar')) return 'archive';
    if (t.includes('json') || t.includes('javascript') || t.includes('typescript')) return 'file';
    return 'paperclip';
  }
}

/** 附件草稿构建器。 */
export class AttachmentDraftFactory {
  /** 浏览器 File → 草稿（走 FileReader 读 dataURL，取逗号后的 base64 段）。 */
  public static fromFile(file: File, id: string): Promise<AttachmentDraft> {
    const kind: AttachmentDraft['kind'] = file.type.startsWith('image/')
      ? 'image'
      : file.type.startsWith('video/')
        ? 'video'
        : 'file';
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result);
        const comma = dataUrl.indexOf(',');
        resolve({
          id,
          name: file.name,
          mediaType: file.type || 'application/octet-stream',
          data: comma >= 0 ? dataUrl.slice(comma + 1) : '',
          kind,
          previewUrl: dataUrl,
          size: file.size,
        });
      };
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }

  /**
   * 服务端 attach.read 结果 → 草稿。
   * kind 只认 image/video，其余（含 audio，前端无预览控件）归 file。
   */
  public static fromRemote(f: RemoteFile, id: string): AttachmentDraft {
    const kind: AttachmentDraft['kind'] = f.kind === 'image' || f.kind === 'video' ? f.kind : 'file';
    return {
      id,
      name: f.name,
      mediaType: f.mediaType,
      data: f.data,
      kind,
      previewUrl: kind === 'file' ? undefined : `data:${f.mediaType};base64,${f.data}`,
      size: f.size,
    };
  }

  /**
   * 失败回执里的图片/文件附件 → 输入区草稿（「编辑后重发」原样回填，不丢图/文件）。
   * 图片没有 name 字段，按序号补一个可读文件名供附件区显示。
   * @param images 原始图片附件
   * @param files 原始文件附件
   * @param idBase 草稿 id 前缀（同一次回填内保持唯一）
   * @returns 附件草稿清单
   */
  public static fromAttachments(
    images: readonly ImageAttachment[],
    files: readonly FileAttachment[],
    idBase = 'att' + Date.now(),
  ): AttachmentDraft[] {
    const drafts: AttachmentDraft[] = [];
    images.forEach((img, i) => {
      const mediaType = img.mediaType ?? 'image/png';
      const ext = mediaType.split('/')[1]?.split(';')[0] ?? 'png';
      const previewUrl = img.url ?? (img.data === undefined ? undefined : `data:${mediaType};base64,${img.data}`);
      drafts.push({
        id: `${idBase}_img_${i}`,
        name: `image_${i + 1}.${ext}`,
        mediaType,
        kind: 'image',
        ...(img.data === undefined ? {} : { data: img.data }),
        ...(img.url === undefined ? {} : { url: img.url }),
        ...(previewUrl === undefined ? {} : { previewUrl }),
      });
    });
    files.forEach((f, i) => {
      const lower = (f.mediaType || '').toLowerCase();
      const kind: AttachmentDraft['kind'] = lower.startsWith('image/')
        ? 'image'
        : lower.startsWith('video/')
          ? 'video'
          : 'file';
      const previewUrl =
        kind === 'file'
          ? undefined
          : (f.url ?? (f.data === undefined ? undefined : `data:${f.mediaType};base64,${f.data}`));
      drafts.push({
        ...f,
        id: `${idBase}_file_${i}`,
        kind,
        ...(previewUrl === undefined ? {} : { previewUrl }),
      });
    });
    return drafts;
  }
}
