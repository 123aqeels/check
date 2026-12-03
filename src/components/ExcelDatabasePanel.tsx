import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Eye,
  FileSpreadsheet,
  Pencil,
  RefreshCw,
  Search,
  Upload,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/apiClient';
import type { ExcelSheetData, ExcelWorkbookInfo } from '../types';

const READ_ONLY_SHEETS = new Set(['User_Sessions', 'Audit_Logs', 'Login_History', 'Role_Permissions']);
const PROTECTED_COLS = new Set(['id', 'password_hash', 'password_salt', 'token_hash', 'status']);

export const ExcelDatabasePanel: React.FC = () => {
  const [workbook, setWorkbook] = useState<ExcelWorkbookInfo | null>(null);
  const [activeSheet, setActiveSheet] = useState<string>('Requests');
  const [sheetData, setSheetData] = useState<ExcelSheetData | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [autoWatch, setAutoWatch] = useState(true);
  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(false);
  const [editingCell, setEditingCell] = useState<{ rowKey: string; col: string; value: string } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const loadWorkbookAndSheet = useCallback(
    async (targetSheet: string, silent = false) => {
      if (!silent) setLoading(true);
      try {
        const [infoRes, sheetRes] = await Promise.all([
          apiFetch('/api/excel/info'),
          apiFetch(`/api/excel/sheets/${encodeURIComponent(targetSheet)}`),
        ]);
        if (infoRes.ok) {
          const infoJson = await infoRes.json();
          setWorkbook(infoJson.workbook);
        }
        if (sheetRes.ok) {
          const sheetJson = await sheetRes.json();
          setSheetData(sheetJson);
        } else if (!silent) {
          const errJson = await sheetRes.json().catch(() => ({}));
          setErr(errJson.error || 'Could not load Excel worksheet.');
        }
      } catch {
        if (!silent) setErr('Unable to reach server to read Excel database.');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    void loadWorkbookAndSheet(activeSheet, false);
  }, [activeSheet, loadWorkbookAndSheet]);

  useEffect(() => {
    if (!autoWatch || editingCell) return;
    const timer = setInterval(() => {
      if (navigator.onLine) {
        void loadWorkbookAndSheet(activeSheet, true);
      }
    }, 5000);
    return () => clearInterval(timer);
  }, [autoWatch, activeSheet, editingCell, loadWorkbookAndSheet]);

  const handleReloadFromDisk = async () => {
    setErr(null);
    setMsg(null);
    try {
      const res = await apiFetch('/api/excel/reload', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        setErr(data.error || 'Reload from Excel disk failed.');
        return;
      }
      setMsg(`Reloaded ${data.totalRowsLoaded} rows across ${data.loadedSheets.length} sheets from Excel disk file.`);
      void loadWorkbookAndSheet(activeSheet, false);
    } catch {
      setErr('Reload request failed.');
    }
  };

  const handleImportExcel = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setErr(null);
    setMsg(null);
    setImporting(true);
    try {
      const arrayBuf = await file.arrayBuffer();
      const bytes = new Uint8Array(arrayBuf);
      let binary = '';
      for (let i = 0; i < bytes.byteLength; i++) {
        binary += String.fromCharCode(bytes[i]);
      }
      const base64Data = btoa(binary);

      const res = await apiFetch('/api/excel/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName: file.name, base64Data }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErr(data.error || 'Failed to import Excel workbook.');
      } else {
        setMsg(
          `Imported ${data.totalRowsLoaded} rows across ${data.loadedSheets.length} worksheets (pre-import backup saved).`
        );
        void loadWorkbookAndSheet(activeSheet, false);
      }
    } catch {
      setErr('Could not read or upload the selected Excel file.');
    } finally {
      setImporting(false);
    }
  };

  const handleSaveCell = async () => {
    if (!editingCell || !sheetData) return;
    setErr(null);
    setMsg(null);
    try {
      const res = await apiFetch('/api/excel/cell', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sheetName: sheetData.sheetName,
          rowKey: editingCell.rowKey,
          column: editingCell.col,
          value: editingCell.value,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErr(data.error || 'Cell update failed.');
        return;
      }
      setMsg(`Updated ${sheetData.sheetName}.${editingCell.col} directly in Excel workbook.`);
      setEditingCell(null);
      void loadWorkbookAndSheet(activeSheet, false);
    } catch {
      setErr('Unable to save cell change.');
    }
  };

  const filteredRows = useMemo(() => {
    if (!sheetData?.rows) return [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return sheetData.rows;
    return sheetData.rows.filter((row) =>
      sheetData.columns.some((col) => String(row[col] ?? '').toLowerCase().includes(q))
    );
  }, [sheetData, searchQuery]);

  const totalWorkbookRows = useMemo(
    () => (workbook?.sheets || []).reduce((acc, s) => acc + s.rowCount, 0),
    [workbook]
  );

  const isSheetEditable = !READ_ONLY_SHEETS.has(activeSheet);
  const pkField = activeSheet === 'System_Config' ? 'key' : 'id';

  return (
    <div className="space-y-5">
      {/* Top Workbook Overview & Controls */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
            <FileSpreadsheet className="w-4 h-4 text-amber-600" />
            Live Backend Excel Database (Save, Maintain &amp; Manipulate)
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 font-mono tabular-nums">
            {workbook ? (
              <>
                {workbook.relativePath} · {(workbook.sizeBytes / 1024).toFixed(1)} KB ·{' '}
                {workbook.sheets.length} sheets · {totalWorkbookRows} total rows · Double-click cells to edit
              </>
            ) : (
              'Connecting to Excel database workbook...'
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setAutoWatch((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
              autoWatch
                ? 'border-emerald-500/60 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-700'
                : 'border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
            }`}
          >
            <Eye className="w-3.5 h-3.5" />
            {autoWatch ? 'Auto-Watch On (5s)' : 'Auto-Watch Off'}
          </button>

          <button
            type="button"
            onClick={() => void loadWorkbookAndSheet(activeSheet, false)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>

          <button
            type="button"
            onClick={handleReloadFromDisk}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer"
          >
            Reload Disk File
          </button>

          <label className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-amber-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:hover:bg-amber-500 transition-colors whitespace-nowrap cursor-pointer">
            <Upload className="w-3.5 h-3.5" />
            {importing ? 'Importing...' : 'Load Excel (.xlsx)'}
            <input
              type="file"
              accept=".xlsx,.xls"
              className="hidden"
              disabled={importing}
              onChange={handleImportExcel}
            />
          </label>
        </div>
      </div>

      {msg && (
        <div className="rounded-lg border border-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 dark:border-emerald-800 px-4 py-2.5 text-xs font-medium text-emerald-800 dark:text-emerald-200">
          {msg}
        </div>
      )}
      {err && (
        <div className="rounded-lg border border-red-300 bg-red-50 dark:bg-red-950/40 dark:border-red-800 px-4 py-2.5 text-xs font-medium text-red-800 dark:text-red-200">
          {err}
        </div>
      )}

      {/* Worksheet Tabs & Live Table Viewer */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-950/50">
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 md:pb-0">
            {(workbook?.sheets || []).map((sheet) => {
              const active = activeSheet.toLowerCase() === sheet.sheetName.toLowerCase();
              return (
                <button
                  key={sheet.sheetName}
                  type="button"
                  onClick={() => {
                    setActiveSheet(sheet.sheetName);
                    setSearchQuery('');
                    setEditingCell(null);
                  }}
                  className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer font-mono tabular-nums ${
                    active
                      ? 'bg-slate-900 text-white dark:bg-amber-600 dark:text-white'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
                  }`}
                >
                  {sheet.sheetName} ({sheet.rowCount})
                </button>
              );
            })}
          </div>

          <div className="relative w-full md:w-64 shrink-0">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={`Filter ${activeSheet} rows...`}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 pl-8 pr-3 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500"
            />
          </div>
        </div>

        {/* Spreadsheet Grid */}
        {loading && !sheetData ? (
          <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
            Reading worksheet {activeSheet} from hub_plant_database.xlsx...
          </div>
        ) : !sheetData || sheetData.columns.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
            Worksheet {activeSheet} has no columns or records yet.
          </div>
        ) : (
          <div className="overflow-x-auto max-h-[540px] overflow-y-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 z-10 bg-slate-100 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="py-2.5 px-3 font-mono text-[11px] font-semibold text-slate-500 dark:text-slate-400 border-r border-slate-200 dark:border-slate-800 text-right w-12">
                    #
                  </th>
                  {sheetData.columns.map((col) => (
                    <th
                      key={col}
                      className="py-2.5 px-3 font-mono text-[11px] font-semibold text-slate-700 dark:text-slate-300 border-r border-slate-200 dark:border-slate-800 whitespace-nowrap"
                    >
                      {col}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {filteredRows.length === 0 ? (
                  <tr>
                    <td
                      colSpan={sheetData.columns.length + 1}
                      className="py-10 text-center text-xs text-slate-500 dark:text-slate-400"
                    >
                      {searchQuery
                        ? `No rows in ${sheetData.sheetName} match "${searchQuery}".`
                        : `Worksheet ${sheetData.sheetName} currently has 0 rows.`}
                    </td>
                  </tr>
                ) : (
                  filteredRows.map((row, idx) => {
                    const rowKey = String(row[pkField] ?? '');
                    return (
                      <tr
                        key={rowKey || idx}
                        className="hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
                      >
                        <td className="py-2 px-3 font-mono text-[11px] text-slate-400 border-r border-slate-100 dark:border-slate-800 text-right tabular-nums">
                          {idx + 1}
                        </td>
                        {sheetData.columns.map((col) => {
                          const rawVal = row[col];
                          const strVal = rawVal === null || rawVal === undefined ? '' : String(rawVal);
                          const canEditCell = isSheetEditable && !PROTECTED_COLS.has(col) && Boolean(rowKey);
                          const isEditing =
                            editingCell?.rowKey === rowKey && editingCell?.col === col;

                          return (
                            <td
                              key={col}
                              title={canEditCell ? 'Double-click to edit Excel cell' : strVal}
                              onDoubleClick={() => {
                                if (canEditCell) {
                                  setEditingCell({ rowKey, col, value: strVal });
                                }
                              }}
                              className="py-2 px-3 font-mono text-[11px] text-slate-800 dark:text-slate-200 border-r border-slate-100 dark:border-slate-800 max-w-[260px] truncate tabular-nums group"
                            >
                              {isEditing ? (
                                <div className="flex items-center gap-1">
                                  <input
                                    type="text"
                                    autoFocus
                                    value={editingCell.value}
                                    onChange={(e) =>
                                      setEditingCell({ ...editingCell, value: e.target.value })
                                    }
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') void handleSaveCell();
                                      if (e.key === 'Escape') setEditingCell(null);
                                    }}
                                    className="w-40 rounded border border-amber-500 bg-white dark:bg-slate-950 px-1.5 py-0.5 text-[11px] font-mono"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => void handleSaveCell()}
                                    className="p-1 text-emerald-700 hover:bg-emerald-50 rounded cursor-pointer"
                                    aria-label="Save cell"
                                  >
                                    <Check className="w-3 h-3" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setEditingCell(null)}
                                    className="p-1 text-slate-500 hover:bg-slate-100 rounded cursor-pointer"
                                    aria-label="Cancel cell edit"
                                  >
                                    <X className="w-3 h-3" />
                                  </button>
                                </div>
                              ) : (
                                <div className="flex items-center justify-between gap-2">
                                  <span className="truncate">
                                    {strVal || <span className="text-slate-300 dark:text-slate-700">—</span>}
                                  </span>
                                  {canEditCell && (
                                    <button
                                      type="button"
                                      onClick={() => setEditingCell({ rowKey, col, value: strVal })}
                                      className="opacity-0 group-hover:opacity-100 p-0.5 text-slate-400 hover:text-amber-600 cursor-pointer shrink-0"
                                      aria-label={`Edit ${col}`}
                                    >
                                      <Pencil className="w-3 h-3" />
                                    </button>
                                  )}
                                </div>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* Sheet Footer */}
        <div className="px-4 py-2.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
          <span>
            Sheet: {activeSheet} · Showing {filteredRows.length} of {sheetData?.totalRows ?? 0} row(s)
          </span>
          <span>
            {sheetData?.lastModified
              ? `Synced ${new Date(sheetData.lastModified).toLocaleString()}`
              : ''}
          </span>
        </div>
      </div>
    </div>
  );
};
