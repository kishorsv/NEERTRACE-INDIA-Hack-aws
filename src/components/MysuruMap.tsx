import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { Search } from 'lucide-react';
import type { WaterPoint, WaterPointStatus } from '../../shared/types';
import { StatusText, VerificationLabel } from './StatusText';

maplibregl.setWorkerUrl(maplibreWorkerUrl);

interface MysuruMapProps {
  waterPoints: WaterPoint[];
  onSelectWaterPoint: (wpId: string) => void;
}

const STATUS_COLOR_HEX: Record<WaterPointStatus, string> = {
  OPERATIONAL: '#15803D',
  DEGRADED: '#D97706',
  UNAVAILABLE: '#DC2626',
  MAINTENANCE: '#0284C7',
  UNKNOWN: '#64748B',
};

export function MysuruMap({ waterPoints, onSelectWaterPoint }: MysuruMapProps) {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapInstanceRef = useRef<maplibregl.Map | null>(null);
  const markersRef = useRef<maplibregl.Marker[]>([]);

  const [statusFilter, setStatusFilter] = useState<'ALL' | WaterPointStatus>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [mapReady, setMapReady] = useState(false);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(searchQuery), 250);
    return () => window.clearTimeout(t);
  }, [searchQuery]);

  const filteredPoints = useMemo(() => {
    const q = debouncedQuery.trim().toLowerCase();
    return waterPoints.filter((wp) => {
      if (statusFilter !== 'ALL' && wp.effectiveStatus !== statusFilter) return false;
      if (
        q &&
        !wp.name.toLowerCase().includes(q) &&
        !wp.ward.toLowerCase().includes(q) &&
        !wp.address.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [waterPoints, statusFilter, debouncedQuery]);

  // Ward-level cluster summary
  const wardClusters = useMemo(() => {
    const clusters = new Map<string, { ward: string; total: number; alerts: number }>();
    for (const wp of filteredPoints) {
      const curr = clusters.get(wp.ward) || { ward: wp.ward, total: 0, alerts: 0 };
      curr.total++;
      if (wp.effectiveStatus === 'UNAVAILABLE' || wp.effectiveStatus === 'DEGRADED' || wp.effectiveStatus === 'MAINTENANCE') {
        curr.alerts++;
      }
      clusters.set(wp.ward, curr);
    }
    return Array.from(clusters.values()).sort((a, b) => b.alerts - a.alerts);
  }, [filteredPoints]);

  useEffect(() => {
    if (!mapContainerRef.current || mapInstanceRef.current) return;

    const map = new maplibregl.Map({
      container: mapContainerRef.current,
      style: {
        version: 8,
        sources: {
          osm: {
            type: 'raster',
            tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
            tileSize: 256,
            attribution: '© OpenStreetMap contributors',
          },
        },
        layers: [
          {
            id: 'osm-tiles',
            type: 'raster',
            source: 'osm',
            minzoom: 0,
            maxzoom: 19,
          },
        ],
      },
      center: [76.647, 12.308],
      zoom: 12.4,
    });

    map.addControl(new maplibregl.NavigationControl(), 'top-right');
    map.on('load', () => setMapReady(true));
    mapInstanceRef.current = map;

    return () => {
      markersRef.current.forEach((m) => m.remove());
      markersRef.current = [];
      map.remove();
      mapInstanceRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map) return;

    markersRef.current.forEach((m) => m.remove());
    markersRef.current = [];

    for (const wp of filteredPoints) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('aria-label', `Inspect ${wp.name} (${wp.effectiveStatus})`);
      btn.title = `${wp.name} · ${wp.effectiveStatus} (${wp.reliabilityScore}/100)`;
      btn.style.width = '22px';
      btn.style.height = '22px';
      btn.style.borderRadius = '9999px';
      btn.style.border = '2.5px solid #ffffff';
      btn.style.backgroundColor = STATUS_COLOR_HEX[wp.effectiveStatus] || '#64748B';
      btn.style.boxShadow = '0 2px 6px rgba(15,23,42,0.45)';
      btn.style.cursor = 'pointer';

      btn.addEventListener('click', () => {
        onSelectWaterPoint(wp.id);
      });

      const marker = new maplibregl.Marker({ element: btn })
        .setLngLat([wp.longitude, wp.latitude])
        .addTo(map);
      markersRef.current.push(marker);
    }
  }, [filteredPoints, onSelectWaterPoint, mapReady]);

  const focusPointOnMap = (wp: WaterPoint) => {
    mapInstanceRef.current?.flyTo({
      center: [wp.longitude, wp.latitude],
      zoom: 14.8,
      duration: 600,
    });
    onSelectWaterPoint(wp.id);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">
            Mysuru Geospatial Reliability Map
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            MapLibre GL JS · OpenStreetMap base layer · Unverified OSM discovery nodes shown in grey
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
            <input
              type="search"
              aria-label="Search water points by location or ward"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search Mysuru ward or kiosk..."
              className="pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 w-56"
            />
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg overflow-x-auto">
            {(['ALL', 'OPERATIONAL', 'DEGRADED', 'UNAVAILABLE', 'MAINTENANCE', 'UNKNOWN'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap transition-colors ${
                  statusFilter === st
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
                }`}
              >
                {st === 'ALL' ? 'All' : st.charAt(0) + st.slice(1).toLowerCase()}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        <div className="lg:col-span-8 rounded-xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-900 flex flex-col h-[500px] lg:h-[620px]">
          <div ref={mapContainerRef} data-testid="mysuru-map-canvas" className="w-full flex-1 min-h-0" />
          <div className="bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-300 shrink-0">
            <span>
              Showing <strong className="font-mono">{filteredPoints.length}</strong> point(s) in Mysuru
            </span>
            <span>
              Green: Operational · Amber: Degraded · Red: Unavailable · Blue: Maintenance · Grey: Unverified OSM
            </span>
          </div>
        </div>

        <div className="lg:col-span-4 space-y-4">
          {/* Ward Cluster Summary */}
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
            <h2 className="text-xs font-semibold text-slate-900 dark:text-white pb-2 border-b border-slate-100 dark:border-slate-800">
              Ward Incident Clusters
            </h2>
            <div className="mt-2 space-y-1.5 max-h-36 overflow-y-auto text-xs">
              {wardClusters.map((c) => (
                <div key={c.ward} className="flex items-center justify-between">
                  <span className="text-slate-700 dark:text-slate-300 truncate">{c.ward}</span>
                  <span className="font-mono tabular-nums text-[11px] text-slate-500">
                    {c.total} pts · {c.alerts > 0 ? <span className="text-rose-600 dark:text-rose-400">{c.alerts} alert</span> : 'nominal'}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Clickable Location Cards */}
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
            <h2 className="text-xs font-semibold text-slate-900 dark:text-white pb-2 border-b border-slate-100 dark:border-slate-800">
              Mapped Locations ({filteredPoints.length})
            </h2>
            <div className="mt-2 space-y-2 max-h-[360px] overflow-y-auto pr-1">
              {filteredPoints.map((wp) => (
                <button
                  key={wp.id}
                  type="button"
                  onClick={() => focusPointOnMap(wp)}
                  className="w-full text-left p-3 rounded-lg border border-slate-200 dark:border-slate-800 hover:border-sky-500 dark:hover:border-sky-500 transition-colors"
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-900 dark:text-white">{wp.name}</span>
                    <span className="text-xs font-mono tabular-nums text-sky-700 dark:text-sky-400 shrink-0">
                      {wp.reliabilityScore}/100
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between gap-2">
                    <StatusText status={wp.effectiveStatus} />
                    <VerificationLabel status={wp.verificationStatus} />
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500 truncate">{wp.ward} · {wp.operatingSchedule}</div>
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
