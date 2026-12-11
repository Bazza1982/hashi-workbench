import { useEffect, useId, useRef, useState } from 'react';

import CanvasIcon from './CanvasIcon.jsx';
import CanvasSwitcher from './CanvasSwitcher.jsx';
import CanvasViewMenu from './CanvasViewMenu.jsx';

function FileMenuItem({
  disabled,
  icon,
  label,
  meta,
  onClick,
}) {
  return (
    <button
      type="button"
      role="menuitem"
      className="canvas-file-menu-item"
      disabled={disabled}
      onClick={onClick}
    >
      <CanvasIcon name={icon} />
      <span className="canvas-file-menu-item-text">
        <span className="canvas-file-menu-item-label">{label}</span>
        {meta ? <span className="canvas-file-menu-item-meta">{meta}</span> : null}
      </span>
    </button>
  );
}

export default function CanvasToolbar({
  activeCanvasId,
  blueboxOrigin = null,
  canvasTitle,
  checksButtonRef,
  checksOpen = false,
  copyState,
  fileMenuState,
  interactionMode,
  onAddGroup,
  onAddNote,
  onDelete,
  canClearCanvas = false,
  onClearCanvas,
  onDuplicateCanvas,
  onConvertGeneric,
  onConvertNagare,
  onConvertSuperloop,
  onCompileWorkflow,
  onDryRunWorkflow,
  onRunWorkflow,
  onExportProtected,
  onExportPublic,
  onExportBlueboxProtected,
  onExportBlueboxPublic,
  onExportWorkflowPackage,
  onFit,
  onImportPublic,
  onImportBluebox,
  onImportWorkflowPackage,
  onNewCanvas,
  onNewFromTemplate,
  onOpenCanvas,
  onOpenEnterprise,
  onOpenAgentAccess,
  onInteractionModeChange,
  canGiveToAgent = false,
  canPolish = false,
  hygieneCount = 0,
  onGiveToAgent,
  onOpenPolish,
  onToggleChecks,
  onToggleProposals,
  onToggleSource,
  onRedo,
  onRefresh,
  onRenameCanvas,
  onSaveCopy,
  onTidyLayout,
  onToggleList,
  onToggleShelf,
  redoAvailable,
  saveState,
  selectionAvailable,
  showList,
  showShelf,
  proposalCount = 0,
  proposalsOpen = false,
  sourceOpen = false,
  sourceStatus = null,
  switcherBusy = false,
  text,
  tidyAvailable = false,
  workflowPackageAvailable = false,
  undoAvailable,
  onUndo,
}) {
  const [fileMenuOpen, setFileMenuOpen] = useState(false);
  const fileMenuRef = useRef(null);
  const fileMenuButtonRef = useRef(null);
  const fileInputRef = useRef(null);
  const workflowPackageInputRef = useRef(null);
  const blueboxInputRef = useRef(null);
  const menuId = useId();
  const fileBusy = fileMenuState?.status === 'exporting'
    || fileMenuState?.status === 'importing'
    || fileMenuState?.status === 'previewing'
    || fileMenuState?.status === 'confirming'
    || fileMenuState?.status === 'compiling'
    || fileMenuState?.status === 'importing_workflow_package'
    || fileMenuState?.status === 'exporting_workflow_package'
    || fileMenuState?.status === 'exporting_bluebox'
    || fileMenuState?.status === 'importing_bluebox';

  useEffect(() => {
    if (!fileMenuOpen) return undefined;
    const menu = fileMenuRef.current?.querySelector('[role="menu"]');
    const items = () => [...(menu?.querySelectorAll('[role="menuitem"]:not([disabled])') || [])];
    const focusItem = (index) => {
      const list = items();
      if (!list.length) return;
      const next = list[(index + list.length) % list.length];
      next?.focus();
    };
    globalThis.queueMicrotask(() => focusItem(0));

    const onPointerDown = (event) => {
      if (!fileMenuRef.current?.contains(event.target)) {
        setFileMenuOpen(false);
      }
    };
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setFileMenuOpen(false);
        fileMenuButtonRef.current?.focus();
        return;
      }
      if (!menu?.contains(event.target) && event.target !== fileMenuButtonRef.current) return;
      const list = items();
      if (!list.length) return;
      const currentIndex = list.indexOf(globalThis.document.activeElement);
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        focusItem(currentIndex < 0 ? 0 : currentIndex + 1);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        focusItem(currentIndex < 0 ? list.length - 1 : currentIndex - 1);
      } else if (event.key === 'Home') {
        event.preventDefault();
        focusItem(0);
      } else if (event.key === 'End') {
        event.preventDefault();
        focusItem(list.length - 1);
      }
    };
    globalThis.document.addEventListener('pointerdown', onPointerDown);
    globalThis.document.addEventListener('keydown', onKeyDown);
    return () => {
      globalThis.document.removeEventListener('pointerdown', onPointerDown);
      globalThis.document.removeEventListener('keydown', onKeyDown);
    };
  }, [fileMenuOpen]);

  return (
    <div className="canvas-toolbar" role="toolbar" aria-label={text.title}>
      <CanvasSwitcher
        activeCanvasId={activeCanvasId}
        // F101: switching only needs the switch to be idle — an unrelated file
        // operation must not disable the Canvas switcher.
        busy={switcherBusy}
        canvasTitle={canvasTitle}
        onDuplicateCanvas={onDuplicateCanvas}
        onNewCanvas={onNewCanvas}
        onOpenCanvas={onOpenCanvas}
        onRenameCanvas={onRenameCanvas}
        saveState={saveState}
        text={text}
      />
      {blueboxOrigin ? (
        <span
          className="canvas-toolbar-bluebox-origin"
          title={`${blueboxOrigin.name} · ${blueboxOrigin.reference}`}
        >
          {text.blueboxBadge} · v{blueboxOrigin.version}
        </span>
      ) : null}
      <span className="canvas-toolbar-divider" aria-hidden="true" />
      <button
        type="button"
        className="canvas-toolbar-compact-action"
        aria-label={text.panTool}
        aria-pressed={interactionMode === 'pan'}
        onClick={() => onInteractionModeChange('pan')}
        title={text.panTool}
      >
        <CanvasIcon name="hand" />
        <span className="canvas-toolbar-action-label">{text.panTool}</span>
      </button>
      <button
        type="button"
        className="canvas-toolbar-compact-action"
        aria-label={text.selectTool}
        aria-pressed={interactionMode === 'select'}
        onClick={() => onInteractionModeChange('select')}
        title={text.selectTool}
      >
        <CanvasIcon name="select" />
        <span className="canvas-toolbar-action-label">{text.selectTool}</span>
      </button>
      <span className="canvas-toolbar-divider" aria-hidden="true" />
      <button
        type="button"
        className="canvas-toolbar-compact-action"
        aria-label={text.addNote}
        title={text.addNote}
        onClick={onAddNote}
      >
        <CanvasIcon name="note" />
        <span className="canvas-toolbar-action-label">{text.addNote}</span>
      </button>
      <button
        type="button"
        className="canvas-toolbar-compact-action"
        aria-label={text.addGroup}
        title={text.addGroup}
        onClick={onAddGroup}
      >
        <CanvasIcon name="group" />
        <span className="canvas-toolbar-action-label">{text.addGroup}</span>
      </button>
      <button
        type="button"
        aria-expanded={showShelf}
        onClick={onToggleShelf}
        title={showShelf ? text.hideShelf : text.showShelf}
      >
        <CanvasIcon name="agent" />
        {text.workflowBlocks}
      </button>
      <span className="canvas-toolbar-divider" aria-hidden="true" />
      <button
        type="button"
        data-canvas-action="delete-selection"
        disabled={!selectionAvailable}
        onClick={onDelete}
        title={text.deleteSelection}
      >
        <CanvasIcon name="trash" />
        {text.remove}
      </button>
      <button
        type="button"
        data-ui-variant="primary"
        disabled={!canGiveToAgent}
        onClick={onGiveToAgent}
        title={text.giveToAgentHint}
      >
        <CanvasIcon name="send" />
        {text.giveToAgent}
      </button>
      <button
        type="button"
        disabled={!canPolish}
        onClick={onOpenPolish}
        title={text.polishHint}
      >
        <CanvasIcon name="tidy" />
        {text.polishAction}
      </button>
      <span className="canvas-toolbar-divider" aria-hidden="true" />
      <CanvasViewMenu
        checksButtonRef={checksButtonRef}
        checksOpen={checksOpen}
        hygieneCount={hygieneCount}
        onFit={onFit}
        onOpenAgentAccess={onOpenAgentAccess}
        onRedo={onRedo}
        onTidyLayout={onTidyLayout}
        onToggleChecks={onToggleChecks}
        onToggleList={onToggleList}
        onToggleProposals={onToggleProposals}
        proposalCount={proposalCount}
        proposalsOpen={proposalsOpen}
        sourceOpen={sourceOpen}
        sourceStatus={sourceStatus}
        onToggleSource={onToggleSource}
        onUndo={onUndo}
        redoAvailable={redoAvailable}
        showList={showList}
        text={text}
        tidyAvailable={tidyAvailable}
        undoAvailable={undoAvailable}
      />
      <div className="canvas-file-menu" ref={fileMenuRef}>
        <button
          ref={fileMenuButtonRef}
          type="button"
          className="canvas-file-menu-trigger"
          data-ui-variant="quiet"
          aria-haspopup="menu"
          aria-expanded={fileMenuOpen}
          aria-controls={menuId}
          disabled={fileBusy}
          onClick={() => setFileMenuOpen((open) => !open)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' && !fileMenuOpen) {
              event.preventDefault();
              setFileMenuOpen(true);
            }
          }}
          title={text.fileMenu}
          aria-label={text.fileMenu}
        >
          <CanvasIcon name="menu" />
          <span>{text.fileMenu}</span>
        </button>
        {fileMenuOpen ? (
          <div
            className="canvas-file-menu-panel"
            id={menuId}
            role="menu"
            aria-label={text.fileMenu}
          >
            <div className="canvas-file-menu-section" role="group" aria-label={text.fileMenuSectionExport}>
              <span className="canvas-file-menu-heading">{text.fileMenuSectionExport}</span>
              <FileMenuItem
                icon="export"
                label={text.exportPublicJson}
                meta={text.exportPublicMeta}
                disabled={fileBusy}
                onClick={() => {
                  setFileMenuOpen(false);
                  onExportPublic?.();
                }}
              />
              <FileMenuItem
                icon="lock"
                label={text.exportProtected}
                meta={text.exportProtectedMeta}
                disabled={fileBusy}
                onClick={() => {
                  setFileMenuOpen(false);
                  onExportProtected?.();
                }}
              />
              <FileMenuItem
                icon="group"
                label={text.blueboxExportEditable}
                meta={text.blueboxExportEditableMeta}
                disabled={fileBusy}
                onClick={() => {
                  setFileMenuOpen(false);
                  onExportBlueboxPublic?.();
                }}
              />
              <FileMenuItem
                icon="lock"
                label={text.blueboxExportProtected}
                meta={text.blueboxExportProtectedMeta}
                disabled={fileBusy}
                onClick={() => {
                  setFileMenuOpen(false);
                  onExportBlueboxProtected?.();
                }}
              />
            </div>
            <div className="canvas-file-menu-separator" role="separator" />
            <div className="canvas-file-menu-section" role="group" aria-label={text.fileMenuSectionConvert}>
              <span className="canvas-file-menu-heading">{text.fileMenuSectionConvert}</span>
              <FileMenuItem
                icon="checks"
                label={text.compileWorkflow}
                meta={text.compileWorkflowMeta}
                disabled={fileBusy}
                onClick={() => {
                  setFileMenuOpen(false);
                  onCompileWorkflow?.();
                }}
              />
              <FileMenuItem
                icon="export"
                label={text.exportWorkflowPackage}
                meta={text.exportWorkflowPackageMeta}
                disabled={fileBusy || !workflowPackageAvailable}
                onClick={() => {
                  setFileMenuOpen(false);
                  onExportWorkflowPackage?.();
                }}
              />
              <FileMenuItem
                icon="checks"
                label={text.dryRunWorkflow}
                meta={text.dryRunWorkflowMeta}
                disabled={fileBusy}
                onClick={() => {
                  setFileMenuOpen(false);
                  onDryRunWorkflow?.();
                }}
              />
              <FileMenuItem
                icon="send"
                label={text.runWorkflow}
                meta={text.runWorkflowMeta}
                disabled={fileBusy}
                onClick={() => {
                  setFileMenuOpen(false);
                  onRunWorkflow?.();
                }}
              />
              <FileMenuItem
                icon="export"
                label={text.convertNagare}
                meta={text.convertNagareMeta}
                disabled={fileBusy}
                onClick={() => {
                  setFileMenuOpen(false);
                  onConvertNagare?.();
                }}
              />
              <FileMenuItem
                icon="export"
                label={text.convertSuperloop}
                meta={text.convertSuperloopMeta}
                disabled={fileBusy}
                onClick={() => {
                  setFileMenuOpen(false);
                  onConvertSuperloop?.();
                }}
              />
              <FileMenuItem
                icon="export"
                label={text.convertGeneric}
                meta={text.convertGenericMeta}
                disabled={fileBusy}
                onClick={() => {
                  setFileMenuOpen(false);
                  onConvertGeneric?.();
                }}
              />
              <p className="canvas-file-menu-hint">{text.convertMenuHint}</p>
            </div>
            <div className="canvas-file-menu-separator" role="separator" />
            <div className="canvas-file-menu-section" role="group" aria-label={text.fileMenuSectionImport}>
              <span className="canvas-file-menu-heading">{text.fileMenuSectionImport}</span>
              <FileMenuItem
                icon="import"
                label={text.importPublicJson}
                disabled={fileBusy}
                onClick={() => {
                  setFileMenuOpen(false);
                  fileInputRef.current?.click();
                }}
              />
              <FileMenuItem
                icon="group"
                label={text.blueboxImportFile}
                disabled={fileBusy}
                onClick={() => {
                  setFileMenuOpen(false);
                  blueboxInputRef.current?.click();
                }}
              />
              <FileMenuItem
                icon="import"
                label={text.importWorkflowPackage}
                meta={text.importWorkflowPackageMeta}
                disabled={fileBusy}
                onClick={() => {
                  setFileMenuOpen(false);
                  workflowPackageInputRef.current?.click();
                }}
              />
            </div>
            <div className="canvas-file-menu-separator" role="separator" />
            <div className="canvas-file-menu-section" role="group" aria-label={text.fileMenuSectionCanvas}>
              <span className="canvas-file-menu-heading">{text.fileMenuSectionCanvas}</span>
              <FileMenuItem
                icon="rename"
                label={text.renameCanvas}
                disabled={fileBusy}
                onClick={() => {
                  setFileMenuOpen(false);
                  onRenameCanvas?.();
                }}
              />
              <FileMenuItem
                icon="newCanvas"
                label={text.newCanvas}
                disabled={fileBusy}
                onClick={() => {
                  setFileMenuOpen(false);
                  onNewCanvas?.();
                }}
              />
              <FileMenuItem
                icon="copy"
                label={text.duplicateCanvas}
                disabled={fileBusy}
                onClick={() => {
                  setFileMenuOpen(false);
                  onDuplicateCanvas?.();
                }}
              />
              <FileMenuItem
                icon="clear"
                label={text.clearCanvas}
                disabled={fileBusy || !canClearCanvas}
                onClick={() => {
                  setFileMenuOpen(false);
                  onClearCanvas?.();
                }}
              />
            </div>
            <div className="canvas-file-menu-separator" role="separator" />
            <div className="canvas-file-menu-section" role="group" aria-label={text.fileMenuSectionTemplates}>
              <span className="canvas-file-menu-heading">{text.fileMenuSectionTemplates}</span>
              <FileMenuItem
                icon="newCanvas"
                label={text.templateIntentSkeleton}
                meta={text.templateIntentSkeletonMeta}
                disabled={fileBusy}
                onClick={() => {
                  setFileMenuOpen(false);
                  onNewFromTemplate?.('intent_skeleton');
                }}
              />
              <FileMenuItem
                icon="note"
                label={text.templateMeetingMinutes}
                meta={text.templateMeetingMinutesMeta}
                disabled={fileBusy}
                onClick={() => {
                  setFileMenuOpen(false);
                  onNewFromTemplate?.('meeting_minutes');
                }}
              />
              <FileMenuItem
                icon="artefact"
                label={text.templateDocumentReview}
                meta={text.templateDocumentReviewMeta}
                disabled={fileBusy}
                onClick={() => {
                  setFileMenuOpen(false);
                  onNewFromTemplate?.('document_review');
                }}
              />
              <FileMenuItem
                icon="agent"
                label={text.templateMultiAgentRelay}
                meta={text.templateMultiAgentRelayMeta}
                disabled={fileBusy}
                onClick={() => {
                  setFileMenuOpen(false);
                  onNewFromTemplate?.('multi_agent_relay');
                }}
              />
              <p className="canvas-file-menu-hint">{text.templateMenuHint}</p>
            </div>
            <div className="canvas-file-menu-separator" role="separator" />
            <div className="canvas-file-menu-section" role="group" aria-label={text.fileMenuSectionOrg}>
              <span className="canvas-file-menu-heading">{text.fileMenuSectionOrg}</span>
              <FileMenuItem
                icon="enterprise"
                label={text.enterpriseMenu}
                disabled={fileBusy}
                onClick={() => {
                  setFileMenuOpen(false);
                  onOpenEnterprise?.();
                }}
              />
            </div>
            <p className="canvas-file-menu-hint" id={`${menuId}-hint`}>{text.importPublicHint}</p>
          </div>
        ) : null}
        <input
          ref={fileInputRef}
          type="file"
          accept=".json,.hashi-canvas.json,.hashicanvas,application/json,application/vnd.hashi.canvas+json,application/vnd.hashi.canvas-protected+json,*/*"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) onImportPublic?.(file);
          }}
        />
        <input
          ref={workflowPackageInputRef}
          type="file"
          accept=".hashiworkflow,application/vnd.hashi.workflow+json,application/json,*/*"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) onImportWorkflowPackage?.(file);
          }}
        />
        <input
          ref={blueboxInputRef}
          type="file"
          accept=".hashi-bluebox.json,.hashibluebox,application/vnd.hashi.bluebox+json,application/vnd.hashi.bluebox-protected+json,application/json,*/*"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) onImportBluebox?.(file);
          }}
        />
      </div>
      <span className={`canvas-save-state ${saveState}`} role="status">
        {saveState === 'saving' ? text.saving
          : saveState === 'saved' ? text.saved
            : saveState === 'conflict' ? text.conflict
              : text.error}
      </span>
      {saveState === 'conflict' ? (
        <>
          <button type="button" onClick={onRefresh}><CanvasIcon name="reload" />{text.reload}</button>
          <button type="button" disabled={copyState?.status === 'saving'} onClick={onSaveCopy}>
            <CanvasIcon name="copy" />
            {text.saveCopy}
          </button>
        </>
      ) : null}
    </div>
  );
}
