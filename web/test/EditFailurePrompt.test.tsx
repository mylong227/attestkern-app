// @vitest-environment jsdom
// 失败后「编辑后重发」：原提交的图片/文件附件必须随文本一起回填，再发送时原样带上。
// 2026-12-27 CR：TaskFailure 早已完整存下 images/files，旧实现只回填 prompt ⇒ 附件丢失。

import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { FileAttachment } from '../src/types/Models.ts';
import type { ImageAttachment } from '../src/ui/models/ChatMessageQueue.ts';
import type { AppHost, AppServices } from '../src/ui/controllers/AppController.ts';
import type { ComposerSeed } from '../src/ui/Shared.ts';
import { ComposerController } from '../src/ui/controllers/ComposerController.ts';
import { Composer } from '../src/ui/components/Composer.tsx';
import { fireEvent, flatApiStub, renderUi } from './RtlHarness.ts';

function makeHost() {
  const state: Record<string, unknown> = {
    events: [], currentThreadId: 't1', sessions: [], streamText: '', finalizedStreamText: '',
    busy: false, activeTool: null, liveInputs: [], toolResults: {}, composerSeed: null,
    chatMode: 'queue', queuedMessages: [], queuePaused: false,
    failure: null,
  };
  const host = {
    patch(action: unknown) {
      const next = typeof action === 'function'
        ? (action as (prev: Record<string, unknown>) => Record<string, unknown>)(state)
        : action;
      Object.assign(state, next);
    },
    getState: () => state,
  };
  return { host, state };
}

function makeController(host: ReturnType<typeof makeHost>['host']) {
  const services = {
    api: flatApiStub({}),
    toast: () => {},
    reducers: { appendFinalText: (events: unknown) => events },
    navigate: () => {},
    stream: {},
    toastSvc: {},
    dialogSvc: {},
  };
  const sessions = {
    async refreshSessions() {},
    clearRemoteBusy() {},
    hasRemoteBusy: () => false,
    streamPhase() {},
    viewAttachment: { attach: () => 1, epoch: () => 1, detached: false },
  };
  return new ComposerController(
    host as unknown as AppHost,
    services as unknown as AppServices,
    sessions as never,
  );
}

const FAILURE = {
  scope: 'submit' as const,
  message: '提交失败',
  retryable: true,
  prompt: '看看这两份附件',
  images: [{ data: 'aGVsbG8=', mediaType: 'image/png' }],
  files: [{ name: 'spec.txt', mediaType: 'text/plain', data: 'c3BlYw==' }],
  at: 1,
};

test('① editFailurePrompt 把原提交的图片/文件附件随文本一起送进 composerSeed', () => {
  const { host, state } = makeHost();
  state.failure = FAILURE;
  const ctrl = makeController(host);
  ctrl.editFailurePrompt();
  const seed = state.composerSeed as ComposerSeed;
  assert.equal(seed.text, FAILURE.prompt);
  assert.equal(seed.nonce, 1);
  assert.ok(seed.attachments !== undefined, '回填指令必须携带附件草稿');
  assert.equal(seed.attachments.length, 2, '图片 + 文件各一条');
  assert.equal(seed.attachments[0]?.kind, 'image');
  assert.equal(seed.attachments[0]?.data, 'aGVsbG8=');
  assert.equal(seed.attachments[0]?.mediaType, 'image/png');
  assert.equal(seed.attachments[0]?.previewUrl, 'data:image/png;base64,aGVsbG8=');
  assert.equal(seed.attachments[1]?.kind, 'file');
  assert.equal(seed.attachments[1]?.name, 'spec.txt');
  assert.equal(seed.attachments[1]?.data, 'c3BlYw==');
});

test('② 无附件失败回填 attachments=[]（清空旧附件），纯附件失败也能回填', () => {
  const { host, state } = makeHost();
  state.failure = { ...FAILURE, prompt: '   ', images: [], files: [] };
  const ctrl = makeController(host);
  ctrl.editFailurePrompt();
  const seed = state.composerSeed as ComposerSeed | null;
  assert.equal(seed, null, '既无文本也无附件时无误回填');

  state.failure = { ...FAILURE, prompt: '', files: [] };
  ctrl.editFailurePrompt();
  const onlyImage = state.composerSeed as ComposerSeed;
  assert.equal(onlyImage.text, '');
  assert.equal(onlyImage.attachments?.length, 1, '纯附件失败只回填图片即可编辑重发');

  state.failure = { ...FAILURE, images: [], files: [] };
  ctrl.editFailurePrompt();
  const none = state.composerSeed as ComposerSeed;
  assert.deepEqual(none.attachments, [], '无附件提交回填空数组，清掉输入框里的残留附件');
});

test('③ Composer 收到回填后展示附件，发送时图片/文件原样上抛（含 url 图片）', () => {
  const sent: { prompt: string; images: unknown[]; files: unknown[] }[] = [];
  const seed: ComposerSeed = {
    text: FAILURE.prompt,
    nonce: 1,
    attachments: [
      {
        id: 'att_img_0', name: 'image_1.png', mediaType: 'image/png',
        kind: 'image', url: 'https://example.test/a.png', previewUrl: 'https://example.test/a.png',
      },
      {
        id: 'att_file_0', name: 'spec.txt', mediaType: 'text/plain',
        kind: 'file', data: 'c3BlYw==',
      },
    ],
  };
  const ui = renderUi(Composer, {
    props: {
      model: 'm1',
      reasoning: 'medium',
      permission: 'default',
      threadId: null,
      seed,
      api: flatApiStub({}),
      onModelChange: () => {},
      onReasoningChange: () => {},
      onPermissionChange: () => {},
      onSend: (prompt: string, images: ImageAttachment[], files: FileAttachment[]) =>
        sent.push({ prompt, images: [...images], files: [...files] }),
    },
  });
  assert.equal(ui.container.querySelector<HTMLTextAreaElement>('textarea')?.value, FAILURE.prompt);
  assert.equal(ui.container.querySelectorAll('.attachments .att').length, 2, '回填的附件出现在附件条');

  fireEvent.click(ui.container.querySelector<HTMLButtonElement>('button.send')!);
  assert.equal(sent.length, 1, '点击发送上抛一次');
  assert.deepEqual(sent[0]?.images, [{ name: 'image_1.png', mediaType: 'image/png', url: 'https://example.test/a.png' }], 'URL 图片不丢 url');
  assert.deepEqual(sent[0]?.files, [{ name: 'spec.txt', mediaType: 'text/plain', data: 'c3BlYw==' }], '文件附件原样重发');
  assert.equal(ui.container.querySelectorAll('.attachments .att').length, 0, '发送后附件草稿清空');
});
