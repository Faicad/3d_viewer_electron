import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useModelStore } from '@/stores/model-store'
import { useHistoryStore, type HistoryEntry } from '@/stores/history-store'
import { useSvgWorkspaceStore, parseSvgViewBox, parseSvgLayers } from '@/stores/svg-workspace-store'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { toast } from 'sonner'
import { stepToGlbCached, decompressStpz } from '@/lib/step-converter'
import { detectFormat, FORMAT_MAP, getDefaultUpAxis, EXT_COLORS, isStepFile, isIgesFile, isBrepFile, MAX_STEP_FILE_SIZE } from '@/config/file-formats'
import { loadFormat, parseStepHeader } from '@/engine/formatLoaders'
import type { FileMeta } from '@/lib/file-meta'
import { setCachedResult } from '@/engine/loaderResultCache'
import { generateThumbnailFromResult, generateSvgThumbnail } from '@/lib/thumbnail-cache/thumbnailGenerator'
import { putThumbnail, cacheKey, getThumbnail } from '@/lib/thumbnail-cache/thumbnailCache'
import { X, Clock, Eye, EyeOff, AlertCircle, Loader2, Trash2 } from 'lucide-react'
import { ContextMenu, type ContextMenuItemDef } from '@/components/ui/ContextMenu'

const PAGE_SIZE = 20

function getExt(name: string): string {
  const i = name.lastIndexOf('.')
  return i >= 0 ? name.slice(i).toLowerCase() : ''
}

export default function HistoryPanel({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation()
  const historyEntries = useHistoryStore((s) => s.entries)

  const [snapshotPaths] = useState(
    () => new Set(useModelStore.getState().loadedFiles.map((f) => f.filePath)),
  )
  const [displayCount, setDisplayCount] = useState(PAGE_SIZE)
  const [previewMode, setPreviewMode] = useState(true)
  const loaderRef = useRef<HTMLDivElement>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; entry: HistoryEntry } | null>(null)
  const removeEntry = useHistoryStore((s) => s.removeEntry)

  const filteredEntries = useMemo(
    () => historyEntries.filter((e) => !snapshotPaths.has(e.filePath)),
    [historyEntries, snapshotPaths],
  )

  const displayedEntries = useMemo(
    () => filteredEntries.slice(0, displayCount),
    [filteredEntries, displayCount],
  )

  const hasMore = displayCount < filteredEntries.length

  const loadMore = useCallback(() => {
    setDisplayCount((prev) => Math.min(prev + PAGE_SIZE, filteredEntries.length))
  }, [filteredEntries.length])

  useEffect(() => {
    const el = loaderRef.current
    if (!el || !hasMore) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) loadMore()
      },
      { rootMargin: '200px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [hasMore, loadMore])

  async function handleEntryClick(entry: HistoryEntry) {
    const store = useModelStore.getState()
    const existing = store.loadedFiles.find((f) => f.filePath === entry.filePath)
    if (existing) {
      // If it's an SVG workspace file, remove via workspace store so both stores stay in sync
      const svgStore = useSvgWorkspaceStore.getState()
      if (existing.format === 'svg' || existing.format === 'dxf') {
        svgStore.removeFile(existing.id)
      } else {
        store.removeLoadedFile(existing.id)
      }
      return
    }

    // Detect format early to decide view switching
    let format = detectFormat(entry.fileName)
    if (!format) {
      toast.error('Unsupported file format: ' + entry.fileName)
      return
    }

    // Determine if we need to switch views (2D ↔ 3D)
    const isIncoming2D = format === 'svg' || format === 'dxf'
    const isCurrently2D = useSvgWorkspaceStore.getState().files.length > 0

    if (isIncoming2D !== isCurrently2D) {
      // View switch needed — clear opposite mode
      if (isCurrently2D) {
        useSvgWorkspaceStore.setState({ files: [], selectedFileId: null })
      }
      store.reset()
    }

    try {
      const result = await window.electronAPI.readFile(entry.filePath)
      if (!result.success || !result.data) {
        toast.error('Load failed: ' + (result.error || 'unknown error'), {
          duration: 8000,
          action: {
            label: t('history.removeRecord'),
            onClick: () => removeEntry(entry.filePath),
          },
        })
        return
      }
      let buffer = result.data

      // ── 2D: SVG / DXF ──────────────────────────────────────────
      if (format === 'svg' || format === 'dxf') {
        const text = new TextDecoder().decode(buffer)

        let svgText: string
        let layers: ReturnType<typeof parseSvgLayers>
        let naturalWidth: number
        let naturalHeight: number

        if (format === 'dxf') {
          const { convertDxfToSvg } = await import('@/lib/dxf-to-svg')
          const dxfResult = await convertDxfToSvg(text)
          svgText = dxfResult.svgText
          layers = dxfResult.layers
          naturalWidth = dxfResult.naturalWidth
          naturalHeight = dxfResult.naturalHeight
        } else {
          svgText = text
          layers = parseSvgLayers(text)
          const vb = parseSvgViewBox(text)
          naturalWidth = vb.naturalWidth
          naturalHeight = vb.naturalHeight
        }

        const fileId = crypto.randomUUID()

        store.addLoadedFile({
          id: fileId,
          fileName: entry.fileName,
          filePath: entry.filePath,
          mtimeMs: entry.mtimeMs,
          buffer,
          format,
          sceneTree: [],
          glbPartInfos: [],
          modelCenteringOffset: null,
          sourceUnit: 'millimeter',
          fileGroup: 'vector',
          loadingPhase: 'done',
          svgLayers: layers,
          svgText: svgText,
        })

        useSvgWorkspaceStore.getState().addFilesBatch([{
          fileId, fileName: entry.fileName, filePath: entry.filePath, svgText,
          layers, naturalWidth, naturalHeight,
        }])

        generateSvgThumbnail(svgText).then((blob) => {
          if (blob) putThumbnail(cacheKey(entry.filePath, entry.mtimeMs ?? Date.now()), blob)
        })

        return
      }

      // ── 3D: CAD / STL / GLB / 3MF / etc. ─────────────────────
      const isStep = isStepFile(entry.fileName)
      const isCadConvert = isStep || isIgesFile(entry.fileName) || isBrepFile(entry.fileName)

      // Decompress STPZ before parsing header and converting
      if (isStep && entry.fileName.toLowerCase().endsWith('.stpz')) {
        const decompressed = decompressStpz(buffer)
        if (decompressed.byteLength > MAX_STEP_FILE_SIZE) {
          toast.error('STPZ decompressed size exceeds 100MB limit')
          return
        }
        buffer = decompressed
      }

      let fileMeta: FileMeta | undefined
      if (isStep) {
        const stepHeader = parseStepHeader(buffer)
        if (stepHeader) fileMeta = { step: stepHeader }
      }

      if (isCadConvert) {
        const cadFormat = isIgesFile(entry.fileName) ? 'iges' : isBrepFile(entry.fileName) ? 'brep' : 'step'
        store.setIsConverting(true)
        try {
          const { buffer: glbBuffer } = await stepToGlbCached(buffer,
            { filePath: entry.filePath, mtimeMs: entry.mtimeMs ?? Date.now() },
            { wasmPath: '/wasm/occt-import-js.wasm', cadFormat },
          )
          buffer = glbBuffer
          format = 'glb'
        } finally {
          store.setIsConverting(false)
        }
      }

      const loadResult = await loadFormat(buffer, format, entry.filePath)
      const fileId = crypto.randomUUID()
      setCachedResult(fileId, loadResult)

      if (!fileMeta) fileMeta = loadResult.fileMeta

      const upAxis = getDefaultUpAxis(format, buffer, entry.fileName)
      generateThumbnailFromResult(loadResult.meshes, loadResult.objects, upAxis)
        .then((blob) => {
          if (blob) putThumbnail(cacheKey(entry.filePath, entry.mtimeMs ?? Date.now()), blob)
        })

      store.addLoadedFile({
        id: fileId,
        fileName: entry.fileName,
        filePath: entry.filePath,
        mtimeMs: entry.mtimeMs,
        buffer,
        format,
        sceneTree: [],
        glbPartInfos: [],
        modelCenteringOffset: null,
        sourceUnit: loadResult.sourceUnit ?? FORMAT_MAP[format].defaultUnit,
        fileGroup: FORMAT_MAP[format].group,
        loadingPhase: 'loading',
        fileMeta,
      })
    } catch (e) {
      store.setIsConverting(false)
      toast.error('Load failed: ' + String(e), {
        duration: 8000,
        action: {
          label: t('history.removeRecord'),
          onClick: () => removeEntry(entry.filePath),
        },
      })
    }
  }

  function handleContextMenu(e: React.MouseEvent, entry: HistoryEntry) {
    e.preventDefault()
    e.stopPropagation()
    setContextMenu({ x: e.clientX, y: e.clientY, entry })
  }

  const contextMenuItems: ContextMenuItemDef[] = contextMenu
    ? [
        {
          label: t('history.removeRecord'),
          icon: Trash2,
          danger: true,
          action: () => {
            if (contextMenu) removeEntry(contextMenu.entry.filePath)
          },
        },
      ]
    : []

  function formatTime(ts: number): string {
    const d = new Date(ts)
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
  }

  return (
    <div className="flex flex-col h-full">
      <div className="p-2 text-xs font-semibold text-muted-foreground border-b flex items-center justify-between shrink-0">
        <span className="flex items-center gap-1.5">
          <Clock className="h-3.5 w-3.5" />
          {t('history.title')}
        </span>
        <div className="flex items-center gap-0.5">
          <Button
            variant="ghost"
            size="icon"
            className="h-5 w-5"
            onClick={() => setPreviewMode((v) => !v)}
            title={previewMode ? t('fileList.listView') : t('fileList.previewView')}
          >
            {previewMode ? <Eye className="h-3 w-3 text-primary" /> : <EyeOff className="h-3 w-3" />}
          </Button>
          <button
            className="h-5 w-5 flex items-center justify-center rounded hover:bg-muted"
            onClick={onClose}
            aria-label="close history panel"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
      <ScrollArea className="flex-1">
        {previewMode ? (
          <PreviewGrid
            entries={displayedEntries}
            gridRef={gridRef}
            onEntryClick={handleEntryClick}
            onContextMenu={handleContextMenu}
          />
        ) : (
          <ListMode
            entries={displayedEntries}
            onEntryClick={handleEntryClick}
            onContextMenu={handleContextMenu}
            formatTime={formatTime}
          />
        )}
        {displayedEntries.length === 0 && (
          <p className="text-xs text-muted-foreground text-center py-8">{t('history.empty')}</p>
        )}
        {hasMore && (
          <div ref={loaderRef} className="flex justify-center py-4">
            <span className="text-xs text-muted-foreground">{t('history.loadingMore')}</span>
          </div>
        )}
      </ScrollArea>
      {contextMenu && (
        <ContextMenu
          position={{ x: contextMenu.x, y: contextMenu.y }}
          items={contextMenuItems}
          onClose={() => setContextMenu(null)}
        />
      )}
    </div>
  )
}

function PreviewGrid({
  entries,
  gridRef,
  onEntryClick,
  onContextMenu,
}: {
  entries: HistoryEntry[]
  gridRef: React.RefObject<HTMLDivElement | null>
  onEntryClick: (entry: HistoryEntry) => void
  onContextMenu: (e: React.MouseEvent, entry: HistoryEntry) => void
}) {
  return (
    <div ref={gridRef} className="p-2 grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))' }}>
      {entries.map((entry) => (
        <HistoryCard key={entry.filePath} entry={entry} onClick={() => onEntryClick(entry)} onContextMenu={(e) => onContextMenu(e, entry)} />
      ))}
    </div>
  )
}

function HistoryCard({ entry, onClick, onContextMenu }: { entry: HistoryEntry; onClick: () => void; onContextMenu: (e: React.MouseEvent) => void }) {
  const ext = getExt(entry.fileName)
  const [thumbUrl, setThumbUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false

    const key = cacheKey(entry.filePath, entry.mtimeMs ?? 0)
    getThumbnail(key).then((blob) => {
      if (cancelled) return
      if (blob) {
        const url = URL.createObjectURL(blob)
        setThumbUrl(url)
        setLoading(false)
      } else {
        setFailed(true)
        setLoading(false)
      }
    })

    return () => {
      cancelled = true
    }
  }, [entry.filePath, entry.mtimeMs])

  useEffect(() => {
    return () => {
      if (thumbUrl) URL.revokeObjectURL(thumbUrl)
    }
  }, [thumbUrl])

  return (
    <div
      className={cn(
        'rounded-lg overflow-hidden cursor-pointer transition-all duration-100 hover:ring-1 hover:ring-primary/40',
      )}
      onClick={onClick}
      onContextMenu={(e) => onContextMenu(e)}
    >
      <div
        className="relative w-full bg-muted flex items-center justify-center overflow-hidden"
        style={{ aspectRatio: '4/3' }}
      >
        {thumbUrl ? (
          <img
            src={thumbUrl}
            alt={entry.fileName}
            className="w-full h-full object-cover opacity-0 transition-opacity duration-300"
            onLoad={(e) => { (e.target as HTMLImageElement).style.opacity = '1' }}
          />
        ) : (
          <PlaceholderCard ext={ext} loading={loading} failed={failed} />
        )}

        <div className="absolute bottom-0 left-0 right-0 bg-black/50 px-1.5 py-0.5">
          <span className="text-[10px] text-white/90 truncate block" title={entry.fileName}>
            {entry.fileName}
          </span>
        </div>
      </div>
    </div>
  )
}

function PlaceholderCard({ ext, loading, failed }: { ext: string; loading: boolean; failed: boolean }) {
  const extLabel = ext ? ext.toUpperCase().slice(1) : '?'

  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 p-2">
      <div
        className="absolute inset-0 opacity-[0.06]"
        style={{
          backgroundImage: `
            linear-gradient(rgba(255,255,255,0.3) 1px, transparent 1px),
            linear-gradient(90deg, rgba(255,255,255,0.3) 1px, transparent 1px)
          `,
          backgroundSize: '16px 16px',
        }}
      />
      <span
        className={cn(
          'relative z-10 text-base font-bold px-2.5 py-1 rounded-md',
          'bg-background/60 backdrop-blur-sm',
          EXT_COLORS[ext] || 'text-muted-foreground',
        )}
      >
        {extLabel}
      </span>
      {loading && (
        <Loader2 className="relative z-10 h-4 w-4 animate-spin text-muted-foreground/60" />
      )}
      {!loading && failed && (
        <AlertCircle className="relative z-10 h-4 w-4 text-muted-foreground/50" />
      )}
    </div>
  )
}

function ListMode({
  entries,
  onEntryClick,
  onContextMenu,
  formatTime,
}: {
  entries: HistoryEntry[]
  onEntryClick: (entry: HistoryEntry) => void
  onContextMenu: (e: React.MouseEvent, entry: HistoryEntry) => void
  formatTime: (ts: number) => string
}) {
  return (
    <div className="p-2 min-w-max">
      {entries.map((entry) => (
        <div
          key={entry.filePath}
          className="flex items-center gap-2 px-2 py-1.5 rounded text-sm cursor-pointer mb-0.5 hover:bg-accent/50 transition-colors whitespace-nowrap"
          onClick={() => onEntryClick(entry)}
          onContextMenu={(e) => onContextMenu(e, entry)}
          title={entry.filePath}
        >
          <span className="text-xs text-muted-foreground shrink-0 w-[130px]">{formatTime(entry.timestamp)}</span>
          <span className="text-foreground">{entry.fileName}</span>
        </div>
      ))}
    </div>
  )
}
