import React from 'react';
import { StudioHeader } from '@/components/builder/StudioHeader';
import { BuilderWorkspace } from '@/components/builder/BuilderWorkspace';

export const metadata = {
  title: 'Visual Form Builder Studio — Dyno Forms',
  description: 'Hierarchical drag-and-drop form builder with live API bindings and real-time previews.',
};

export default function BuilderPage() {
  return (
    <div className="h-screen flex flex-col bg-slate-100 overflow-hidden">
      {/* Studio Top Navigation Bar */}
      <StudioHeader />

      {/* Main Studio Workspace */}
      <BuilderWorkspace />
    </div>
  );
}
