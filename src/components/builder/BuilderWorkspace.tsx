'use client';

import React from 'react';
import { useFormBuilderStore } from '@/store/useFormBuilderStore';
import { ComponentPalette } from '@/components/builder/ComponentPalette';
import { BuilderCanvas } from '@/components/builder/BuilderCanvas';
import { PropertyInspector } from '@/components/builder/PropertyInspector';
import { StudioIntegrationsPanel } from '@/components/builder/StudioIntegrationsPanel';

export function BuilderWorkspace() {
  const previewMode = useFormBuilderStore((s) => s.previewMode);

  if (previewMode === 'integrations') {
    return <StudioIntegrationsPanel />;
  }

  return (
    <div className="flex-1 flex overflow-hidden">
      {/* Left: Palette Library */}
      <ComponentPalette />

      {/* Center: Interactive Drag-and-Drop Canvas / Live Preview */}
      <BuilderCanvas />

      {/* Right: Property & API Inspector */}
      <PropertyInspector />
    </div>
  );
}
