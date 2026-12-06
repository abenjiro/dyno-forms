'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Layers, RefreshCw } from 'lucide-react';
import { AuthNav } from '@/components/auth/AuthNav';
import { IntegrationsManager } from '@/components/integrations/IntegrationsManager';

export default function OrganizationIntegrationsPage() {
  const router = useRouter();
  const [orgId, setOrgId] = useState<string | null>(null);
  const [orgName, setOrgName] = useState<string>('Workspace');
  const [groups, setGroups] = useState<Array<{ id: string; name: string }>>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const loadContext = async () => {
      try {
        const [meRes, groupsRes] = await Promise.all([
          fetch('/api/auth/me'),
          fetch('/api/groups'),
        ]);

        if (!meRes.ok) {
          router.push('/login');
          return;
        }

        const meData = await meRes.json();
        if (!meData.user?.activeOrg?.id) {
          router.push('/login');
          return;
        }

        setOrgId(meData.user.activeOrg.id);
        setOrgName(meData.user.activeOrg.name || 'Workspace');

        if (groupsRes.ok) {
          const gData = await groupsRes.json();
          setGroups((gData.groups || []).map((g: any) => ({ id: g.id, name: g.name })));
        }
      } catch (err) {
        console.error('Failed to load org context:', err);
      } finally {
        setLoading(false);
      }
    };

    loadContext();
  }, []);

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <header className="bg-white border-b border-slate-200 sticky top-0 z-30">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <Link
              href="/dashboard"
              className="p-2 -ml-2 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-xl transition-colors"
              title="Back to Dashboard"
            >
              <ArrowLeft className="w-5 h-5" />
            </Link>

            <div className="flex items-center space-x-2">
              <Layers className="w-4 h-4 text-blue-600" />
              <span className="font-semibold text-slate-900 text-sm">{orgName}</span>
              <span className="text-slate-300">/</span>
              <span className="px-2 py-0.5 rounded-md text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
                Global &amp; Group Integrations
              </span>
            </div>
          </div>

          <AuthNav />
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 flex-1 w-full">
        {loading || !orgId ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-16 flex flex-col items-center justify-center">
            <RefreshCw className="w-8 h-8 text-blue-600 animate-spin mb-2" />
            <p className="text-xs font-semibold text-slate-600">Loading workspace integrations...</p>
          </div>
        ) : (
          <IntegrationsManager mode="org" orgId={orgId} groups={groups} />
        )}
      </main>
    </div>
  );
}
