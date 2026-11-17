import React, { useEffect, useMemo, useState } from 'react';
import { Plus, Search, Trash2, X } from 'lucide-react';
import type { UserRecord, WaterPoint, WaterPointCategory, WaterPointStatus } from '../../shared/types';
import { apiFetch } from '../utils/api';
import { StatusText, VerificationLabel } from './StatusText';

interface WaterPointsViewProps {
  waterPoints: WaterPoint[];
  currentUser: UserRecord | null;
  onSelectWaterPoint: (wpId: string) => void;
  onRefresh: () => void;
}

export function WaterPointsView({
  waterPoints,
  currentUser,
  onSelectWaterPoint,
  onRefresh,
}: WaterPointsViewProps) {
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | WaterPointStatus>('ALL');
  const [page, setPage] = useState(1);
  const pageSize = 8;

  const [serverPageItems, setServerPageItems] = useState<WaterPoint[] | null>(null);
  const [serverTotal, setServerTotal] = useState<number | null>(null);
  const [serverTotalPages, setServerTotalPages] = useState<number | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [ward, setWard] = useState('Ward 24 - Devaraja');
  const [latitude, setLatitude] = useState('12.3105');
  const [longitude, setLongitude] = useState('76.6512');
  const [category, setCategory] = useState<WaterPointCategory>('PUBLIC_KIOSK');
  const [schedule, setSchedule] = useState('06:00 - 21:00 IST');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const canManage = currentUser?.role === 'OPS_MANAGER' || currentUser?.role === 'SUPER_ADMIN';
  const canDelete = currentUser?.role === 'SUPER_ADMIN';

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setServerPageItems(null);
      setServerTotal(null);
      setServerTotalPages(null);
      return;
    }

    let cancelled = false;
    const params = new URLSearchParams({
      page: String(page),
      limit: String(pageSize),
      status: statusFilter,
    });
    if (debouncedSearch.trim()) {
      params.set('q', debouncedSearch.trim());
    }

    apiFetch<{
      waterPoints: WaterPoint[];
      pagination?: { total: number; totalPages: number };
      offlineCache?: boolean;
    }>(`/api/v1/water-points?${params.toString()}`)
      .then((res) => {
        if (cancelled) return;
        if (res.offlineCache || !res.pagination) {
          setServerPageItems(null);
          setServerTotal(null);
          setServerTotalPages(null);
        } else {
          setServerPageItems(res.waterPoints);
          setServerTotal(res.pagination.total);
          setServerTotalPages(res.pagination.totalPages);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setServerPageItems(null);
          setServerTotal(null);
          setServerTotalPages(null);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [debouncedSearch, statusFilter, page, waterPoints]);

  const localFiltered = useMemo(() => {
    const q = debouncedSearch.trim().toLowerCase();
    return waterPoints.filter((wp) => {
      if (statusFilter !== 'ALL' && wp.effectiveStatus !== statusFilter) return false;
      if (
        q &&
        !wp.name.toLowerCase().includes(q) &&
        !wp.code.toLowerCase().includes(q) &&
        !wp.ward.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [waterPoints, debouncedSearch, statusFilter]);

  const totalCount = serverTotal ?? localFiltered.length;
  const totalPages = serverTotalPages ?? Math.max(1, Math.ceil(localFiltered.length / pageSize));
  const paginated = serverPageItems ?? localFiltered.slice((page - 1) * pageSize, page * pageSize);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      await apiFetch('/api/v1/water-points', {
        method: 'POST',
        body: JSON.stringify({
          name,
          address,
          ward,
          latitude: Number(latitude),
          longitude: Number(longitude),
          category,
          operatingSchedule: schedule,
        }),
      });
      setShowCreate(false);
      setName('');
      setAddress('');
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create water point');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (wp: WaterPoint) => {
    try {
      await apiFetch(`/api/v1/water-points/${wp.id}`, { method: 'DELETE' });
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">
            Water Points Registry
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Searchable civic inventory separating verified points from OSM discovery candidates
          </p>
        </div>
        {canManage && (
          <button
            type="button"
            onClick={() => setShowCreate(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-sky-700 hover:bg-sky-800 rounded-lg whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Register Water Point</span>
          </button>
        )}
      </div>

      {error && (
        <div className="p-3 rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            aria-label="Filter water points"
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1); }}
            placeholder="Filter by code, name, or ward..."
            className="pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 w-64"
          />
        </div>

        <select
          aria-label="Filter by operational status"
          value={statusFilter}
          onChange={(e) => { setStatusFilter(e.target.value as 'ALL' | WaterPointStatus); setPage(1); }}
          className="px-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
        >
          <option value="ALL">All Statuses</option>
          <option value="OPERATIONAL">Operational</option>
          <option value="DEGRADED">Degraded Flow</option>
          <option value="UNAVAILABLE">Unavailable</option>
          <option value="MAINTENANCE">Maintenance</option>
          <option value="UNKNOWN">Unknown / Unverified</option>
        </select>
      </div>

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
              <th className="py-3 px-4 font-medium">Code</th>
              <th className="py-3 px-4 font-medium">Location & Ward</th>
              <th className="py-3 px-4 font-medium">Effective Status</th>
              <th className="py-3 px-4 font-medium">Provenance</th>
              <th className="py-3 px-4 font-medium text-right">Reliability</th>
              <th className="py-3 px-4 font-medium text-right">Confidence</th>
              <th className="py-3 px-4 font-medium text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {paginated.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-8 text-center text-slate-500">
                  No matching water points found.
                </td>
              </tr>
            ) : (
              paginated.map((wp) => (
                <tr key={wp.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="py-3 px-4 font-mono text-slate-600 dark:text-slate-300 whitespace-nowrap">
                    {wp.code}
                  </td>
                  <td className="py-3 px-4">
                    <button
                      type="button"
                      onClick={() => onSelectWaterPoint(wp.id)}
                      className="font-semibold text-slate-900 dark:text-white hover:text-sky-700 dark:hover:text-sky-400 text-left"
                    >
                      {wp.name}
                    </button>
                    <div className="text-[11px] text-slate-500">{wp.ward} · {wp.isDemoData ? 'Demo Data' : wp.dataSource}</div>
                  </td>
                  <td className="py-3 px-4">
                    <StatusText status={wp.effectiveStatus} />
                  </td>
                  <td className="py-3 px-4">
                    <VerificationLabel status={wp.verificationStatus} />
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                    {wp.reliabilityScore}/100
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                    {wp.confidencePct}% ({wp.confidenceLabel})
                  </td>
                  <td className="py-3 px-4 text-right whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => onSelectWaterPoint(wp.id)}
                      className="text-sky-700 dark:text-sky-400 font-medium hover:underline mr-3"
                    >
                      Inspect
                    </button>
                    {canDelete && (
                      <button
                        type="button"
                        onClick={() => handleDelete(wp)}
                        aria-label={`Delete ${wp.name}`}
                        className="text-rose-600 hover:text-rose-800 inline-flex items-center"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
      <div className="flex items-center justify-between text-xs text-slate-500">
        <span>
          Page {page} of {totalPages} ({totalCount} total)
        </span>
        <div className="flex gap-2">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => setPage((p) => p - 1)}
            className="px-3 py-1 rounded border border-slate-300 dark:border-slate-700 disabled:opacity-40"
          >
            Previous
          </button>
          <button
            type="button"
            disabled={page >= totalPages}
            onClick={() => setPage((p) => p + 1)}
            className="px-3 py-1 rounded border border-slate-300 dark:border-slate-700 disabled:opacity-40"
          >
            Next
          </button>
        </div>
      </div>

      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-slate-800">
              <h2 className="text-base font-semibold">Register New Water Point</h2>
              <button type="button" onClick={() => setShowCreate(false)} aria-label="Close modal">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreate} className="mt-4 space-y-3 text-xs">
              <div>
                <label className="block font-medium mb-1">Water Point Name</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block font-medium mb-1">Address</label>
                <input
                  type="text"
                  required
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-medium mb-1">Ward</label>
                  <input
                    type="text"
                    required
                    value={ward}
                    onChange={(e) => setWard(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Category</label>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value as WaterPointCategory)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="PUBLIC_KIOSK">Public Kiosk</option>
                    <option value="RO_ATM_PLANT">RO ATM Plant</option>
                    <option value="STANDPOST_TAP">Standpost Tap</option>
                    <option value="TRANSIT_HUB_TAP">Transit Hub Tap</option>
                    <option value="HANDPUMP_BOREWELL">Handpump Borewell</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-medium mb-1">Latitude</label>
                  <input
                    type="number"
                    step="0.0001"
                    required
                    value={latitude}
                    onChange={(e) => setLatitude(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Longitude</label>
                  <input
                    type="number"
                    step="0.0001"
                    required
                    value={longitude}
                    onChange={(e) => setLongitude(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block font-medium mb-1">Operating Schedule</label>
                <input
                  type="text"
                  value={schedule}
                  onChange={(e) => setSchedule(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
              <button
                type="submit"
                disabled={saving}
                className="w-full py-2.5 text-xs font-semibold text-white bg-sky-700 hover:bg-sky-800 rounded-lg"
              >
                {saving ? 'Saving...' : 'Save Water Point'}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
