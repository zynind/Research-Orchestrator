import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_SEND_TURN_MAX_IMAGE_BYTES } from "@t3tools/contracts/chatAttachment";
import * as Option from "effect/Option";
import { msg, useMessages } from "gt-react";
import { type ClipboardEvent, useRef, useState } from "react";

import {
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  composerTargetKey,
  DraftId,
  questionAttachmentDraftEnvironmentPrefix,
  useComposerDraftStore,
  useComposerThreadDraft,
} from "../../composerDraftStore";
import { readResizeImageAttachments } from "../../hooks/useResizeImageAttachments";
import { useTheme } from "../../hooks/useTheme";
import {
  releaseAttachmentUpload,
  releaseDraftAttachment,
  releaseDraftAttachments,
  startAttachmentUpload,
} from "../../lib/attachmentUploadQueue";
import { prepareImageForAttachment } from "../../lib/imageCompression";
import { useServerConfigs } from "../../state/entities";
import { usePreparedConnection } from "../../state/session";
import { prepareTurnAttachments } from "../chat/chatViewSend";
import {
  clipboardHtmlImageContent,
  clipboardImageNotReady,
  composerOtherFilesForPresentation,
  environmentFileUploadLimit,
  fileAttachmentStagingLimit,
  imagesToAttachBesidePastedText,
  isPreviewableComposerVideo,
  readComposerImageBytes,
  shouldHandleComposerAttachmentPaste,
} from "../chat/composerAttachmentFiles";
import {
  ComposerAttachButton,
  ComposerAttachInput,
  ComposerAttachmentFileList,
  ComposerAttachmentMediaRow,
  ComposerFilePreviewDialog,
} from "../chat/ComposerAttachmentStrip";
import { ExpandedImageDialog } from "../chat/ExpandedImageDialog";
import type { ExpandedImagePreview } from "../chat/ExpandedImagePreview";
import { serializeComposerImages } from "../chat/composerImagePersistence";
import {
  countPreparingComposerImages,
  usePreparingComposerImages,
} from "../chat/preparingComposerImages";
import { useComposerAttachmentIntake } from "../chat/useComposerAttachmentIntake";
import { makeWorkspaceFileDropHandlers, splitTransferredFiles } from "../chat/workspaceFileDrop";
import { toastManager } from "../ui/toast";

const NO_FILES_INLINE: ReadonlySet<string> = new Set();
/** The intake only hands it back with an error; the chat has no thread before it is sent. */
const UNSENT = ThreadId.make("unsent-orchestrator-chat");

/** A ref that reads the draft as it is now. Outside the hook, as React Compiler takes no getter. */
const liveRef = <A,>(read: () => A) => ({
  get current() {
    return read();
  },
});

const showError = (title: string | null) => {
  if (title !== null) toastManager.add({ type: "error", title });
};

/**
 * The unsent message of a chat that has no thread yet, with its images and files, by the parts of
 * the usual composer: its draft, compression, uploads, and tiles.
 */
export function useUnsentChat(environmentId: EnvironmentId, runId: string) {
  const m = useMessages();
  const { resolvedTheme } = useTheme();
  const config = useServerConfigs().get(environmentId) ?? null;
  const { maxFileAttachmentBytes, indirectRoute } = environmentFileUploadLimit(
    config,
    Option.getOrNull(usePreparedConnection(environmentId)),
  );
  const connected = config !== null;
  const fileStagingLimit = fileAttachmentStagingLimit({
    attachmentUploadsCapabilityKnown: connected,
    supportsAttachmentUploads: connected,
    maxFileAttachmentBytes,
  });
  const target = DraftId.make(
    `${questionAttachmentDraftEnvironmentPrefix(environmentId)}orchestrator-${runId}`,
  );
  const targetKey = composerTargetKey(target);
  const { images, files, prompt } = useComposerThreadDraft(target);
  const preparing = usePreparingComposerImages(targetKey);
  const [dragging, setDragging] = useState(false);
  const [expanded, setExpanded] = useState<ExpandedImagePreview | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const promptRef = useRef("");
  const editorRef = useRef(null);
  const revertingRef = useRef(false);
  const store = useComposerDraftStore.getState;
  const held = () => store().getComposerDraft(target);
  const upload = (image: ComposerImageAttachment | ComposerFileAttachment) =>
    startAttachmentUpload({ environmentId, image, draftTarget: target });
  const addImages: Parameters<typeof useComposerAttachmentIntake>[0]["addComposerImagesToDraft"] = (
    added,
    addition,
  ) => {
    const ids = store().addImages(target, added, addition ? { addition } : undefined);
    const kept = added.filter(({ id }) => ids.includes(id));
    kept.forEach(upload);
    // The text outlives a reload, so its images do too.
    void serializeComposerImages(kept, []).then((saved) =>
      store().appendPersistedAttachments(target, kept, saved),
    );
    return ids;
  };
  const removeImage = (id: string) => {
    releaseAttachmentUpload(id);
    store().removeImage(target, id);
  };
  const removeFile = (id: string) => {
    const file = held()?.files.find((each) => each.id === id);
    if (file) releaseDraftAttachment(file);
    store().removeFile(target, id);
  };
  const { addComposerAttachments, removeComposerImage } = useComposerAttachmentIntake({
    isPasteAsTextShortcutTaken: () => true,
    activeThreadId: UNSENT,
    activePendingProgress: null,
    activePendingIsResponding: false,
    pendingUserInputs: [],
    supportsQuestionAttachments: false,
    isLiteralPendingAnswer: false,
    projectSelectionRequired: false,
    questionAttachmentTarget: null,
    attachmentTargetKey: targetKey,
    attachmentDraftTarget: target,
    fileStagingLimit,
    indirectUploadRoute: indirectRoute,
    promptRef,
    composerImagesRef: liveRef(
      () => useComposerDraftStore.getState().getComposerDraft(target)?.images ?? [],
    ),
    composerFilesRef: liveRef(
      () => useComposerDraftStore.getState().getComposerDraft(target)?.files ?? [],
    ),
    composerEditorRef: editorRef,
    isRevertingCheckpointRef: revertingRef,
    setThreadError: (_, error) => showError(error),
    countReservedAttachments: () => {
      const draft = held();
      return (
        (draft?.images.length ?? 0) +
        (draft?.files.length ?? 0) +
        countPreparingComposerImages(targetKey)
      );
    },
    addComposerImage: (image, addition) => addImages([image], addition),
    addComposerImagesToDraft: addImages,
    addComposerFilesToDraft: (added, options) => {
      const result = store().addFiles(target, added, { ...options, appendReference: false });
      for (const file of held()?.files ?? [])
        if (result.committedIds.includes(file.id)) upload(file);
      return result;
    },
    removeComposerImageFromDraft: removeImage,
    // A plain text box holds no chips: everything attached shows above it.
    insertAttachmentReferences: () => false,
  });
  const add = (added: File[]) => void addComposerAttachments(added, { skipImageInlineChip: true });
  const saveImageEdit = async (id: string, file: File) => {
    const prepared = await prepareImageForAttachment(file, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES, {
      resize: readResizeImageAttachments(),
    }).catch(() => null);
    if (!prepared?.ok) return null;
    await readComposerImageBytes(prepared.file);
    releaseAttachmentUpload(id);
    if (!store().replaceImageFile(target, id, prepared.file)) return null;
    const stored = held()?.images.find((image) => image.id === id);
    if (stored === undefined) return null;
    upload(stored);
    return { src: stored.previewUrl, file: stored.file };
  };
  const notReady = () =>
    showError(m(msg("The pasted image has not finished copying. Paste again in a moment.")));
  const onPaste = (event: ClipboardEvent<HTMLElement>) => {
    const data = event.clipboardData;
    const { files: pasted, folders, unreadyImages } = splitTransferredFiles(data);
    if (clipboardImageNotReady({ types: data.types, files: pasted, folders, unreadyImages })) {
      event.preventDefault();
      return notReady();
    }
    if (pasted.length === 0) return;
    const plainText = data.getData("text/plain");
    const html = plainText === "" ? "none" : clipboardHtmlImageContent(data.getData("text/html"));
    if (
      shouldHandleComposerAttachmentPaste({
        files: pasted,
        plainText,
        htmlIsOnlyImage: html === "only-image",
      })
    ) {
      event.preventDefault();
      return add(pasted);
    }
    const beside = imagesToAttachBesidePastedText({
      files: pasted,
      plainText,
      htmlHasImageAndText: html === "image-and-text",
    });
    if (beside.length > 0) add(beside);
  };
  const videos = files.filter((file) => isPreviewableComposerVideo(file, environmentId));
  const others = composerOtherFilesForPresentation(files, environmentId, NO_FILES_INLINE);
  const previewed = files.find(({ id }) => id === previewId);
  return {
    prompt,
    setPrompt: (text: string) => store().setPrompt(target, text),
    /** An image is still being compressed, so a message sent now would go without it. */
    preparing: preparing.length > 0,
    dragging,
    onPaste,
    dropHandlers: makeWorkspaceFileDropHandlers({
      setDragActive: setDragging,
      addFiles: add,
      addFolders: () => {},
      onUnreadyImages: notReady,
    }),
    /** What the message carries besides its text, once every upload has arrived. Rejects when one cannot go out. */
    attachments: () => {
      const draft = held();
      const attachments = [...(draft?.images ?? []), ...(draft?.files ?? [])];
      attachments.forEach(upload);
      return prepareTurnAttachments({
        environmentId,
        attachments,
        usesAttachmentUploads: true,
        draftTarget: target,
      });
    },
    /** Once the message is sent, which keeps what it carries. */
    clear: () => {
      const draft = held();
      if (draft) releaseDraftAttachments([...draft.images, ...draft.files]);
      store().clearComposerContent(target);
    },
    tiles: (
      <>
        {images.length + preparing.length + videos.length === 0 ? null : (
          <ComposerAttachmentMediaRow
            images={images}
            expandedImages={images}
            preparingImages={preparing}
            videos={videos}
            pendingSnapShotAnimations={[]}
            pendingSnapShotIds={[]}
            uncommittedSnapShotIds={[]}
            nonPersistedImageIds={[]}
            snapShotAnimations={false}
            supportsAttachmentUploads={connected}
            maxFileAttachmentBytes={maxFileAttachmentBytes}
            environmentId={environmentId}
            attachmentDraftTarget={target}
            canOperateThread
            onCopySnapshot={() => Promise.resolve()}
            onSaveImageEdit={saveImageEdit}
            onExpandImage={setExpanded}
            onFileOpen={() => {}}
            onRemoveImage={removeComposerImage}
            onRemoveFile={removeFile}
          />
        )}
        {others.length === 0 ? null : (
          <ComposerAttachmentFileList
            files={others}
            resolvedTheme={resolvedTheme}
            supportsAttachmentUploads={connected}
            maxFileAttachmentBytes={maxFileAttachmentBytes}
            fileStagingLimit={fileStagingLimit}
            environmentId={environmentId}
            attachmentDraftTarget={target}
            canOperateThread
            onPreviewFile={setPreviewId}
            onRemoveFile={removeFile}
          />
        )}
        <ComposerAttachInput ref={inputRef} onPickFiles={add} />
        {expanded === null ? null : (
          <ExpandedImageDialog preview={expanded} onClose={() => setExpanded(null)} />
        )}
        {previewed === undefined ? null : (
          <ComposerFilePreviewDialog
            file={previewed}
            onRemove={removeFile}
            onPreviewFileIdChange={setPreviewId}
          />
        )}
      </>
    ),
    button: <ComposerAttachButton onOpenPicker={() => inputRef.current?.click()} />,
  };
}
