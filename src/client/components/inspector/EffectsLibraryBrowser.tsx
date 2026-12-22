import React, { useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, Layers, Plus, Search, Sparkles, Wand2, X } from 'lucide-react';
import {
  queryVideoEffectsLibrary,
  VIDEO_EFFECT_CATEGORIES,
  VIDEO_EFFECT_RECIPES,
  type VideoEffectCategoryId,
} from '../../../core/operators';
import type { WorkMode } from '../../../core/types';

interface EffectsLibraryBrowserProps {
  workMode: WorkMode;
  onAddEffect: (effectType: string) => void;
  onApplyRecipe?: (recipeId: string) => void;
}

export const EffectsLibraryBrowser: React.FC<EffectsLibraryBrowserProps> = ({
  workMode,
  onAddEffect,
  onApplyRecipe,
}) => {
  const [expanded, setExpanded] = useState<boolean>(true);
  const [activeTab, setActiveTab] = useState<'effects' | 'recipes'>('effects');
  const [category, setCategory] = useState<VideoEffectCategoryId>('all');
  const [query, setQuery] = useState<string>('');
  const [showAdvancedInSimple, setShowAdvancedInSimple] = useState<boolean>(false);

  const visibleEffects = useMemo(
    () =>
      queryVideoEffectsLibrary({
        category,
        query,
        workMode,
        includeAdvancedInSimple: showAdvancedInSimple,
      }),
    [category, query, workMode, showAdvancedInSimple]
  );

  const visibleRecipes = useMemo(() => {
    const q = query.trim().toLowerCase();
    return VIDEO_EFFECT_RECIPES.filter((recipe) => {
      if (category !== 'all' && recipe.category !== category) return false;
      if (workMode === 'simple' && !showAdvancedInSimple && !q && recipe.tier === 'advanced') {
        return false;
      }
      if (!q) return true;
      return `${recipe.name} ${recipe.description} ${recipe.steps.map((s) => s.operatorId).join(' ')}`
        .toLowerCase()
        .includes(q);
    });
  }, [category, query, workMode, showAdvancedInSimple]);

  return (
    <div className="rounded-lg bg-[#0D1017] border border-slate-800 overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="w-full px-2.5 py-1.5 flex items-center justify-between text-[11px] font-medium text-slate-200 hover:bg-slate-800/40 cursor-pointer"
      >
        <span className="flex items-center gap-1.5">
          <Layers className="w-3.5 h-3.5 text-emerald-400" />
          Biblioteca de efectos ({visibleEffects.length})
        </span>
        {expanded ? (
          <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
        ) : (
          <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
        )}
      </button>

      {expanded && (
        <div className="p-2 border-t border-slate-800/80 space-y-2">
          {/* Mode switcher: Individual Effects vs Curated Recipes */}
          <div className="grid grid-cols-2 gap-1 p-0.5 rounded bg-[#090B10] border border-slate-800">
            <button
              type="button"
              onClick={() => setActiveTab('effects')}
              className={`px-2 py-1 rounded text-[10px] font-medium flex items-center justify-center gap-1 cursor-pointer transition-colors ${
                activeTab === 'effects'
                  ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/35'
                  : 'text-slate-400 hover:text-slate-200 border border-transparent'
              }`}
            >
              <Sparkles className="w-3 h-3" />
              Efectos ({visibleEffects.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('recipes')}
              className={`px-2 py-1 rounded text-[10px] font-medium flex items-center justify-center gap-1 cursor-pointer transition-colors ${
                activeTab === 'recipes'
                  ? 'bg-violet-500/20 text-violet-200 border border-violet-500/35'
                  : 'text-slate-400 hover:text-slate-200 border border-transparent'
              }`}
            >
              <Wand2 className="w-3 h-3" />
              Recetas ({visibleRecipes.length})
            </button>
          </div>

          {/* Search input */}
          <div className="relative">
            <Search className="w-3 h-3 text-slate-500 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Buscar blur, grano, glitch, espejo..."
              aria-label="Buscar efecto de vídeo"
              className="w-full pl-6 pr-6 py-1 rounded bg-[#090B10] border border-slate-700/80 text-[11px] text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="Limpiar búsqueda"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          {/* Category filter row */}
          <div className="flex flex-wrap gap-1">
            {VIDEO_EFFECT_CATEGORIES.map((cat) => {
              const active = category === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setCategory(cat.id)}
                  title={cat.description}
                  className={`px-1.5 py-0.5 rounded text-[10px] border cursor-pointer transition-colors ${
                    active
                      ? 'bg-emerald-500/20 border-emerald-500/45 text-emerald-200'
                      : 'bg-[#121620] border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                  }`}
                >
                  {cat.shortLabel}
                </button>
              );
            })}
          </div>

          {/* Simple mode toggle for advanced effects */}
          {workMode === 'simple' && (
            <label className="flex items-center justify-between text-[10px] text-slate-400 px-1 cursor-pointer">
              <span>Mostrar efectos avanzados</span>
              <input
                type="checkbox"
                checked={showAdvancedInSimple}
                onChange={(e) => setShowAdvancedInSimple(e.target.checked)}
                className="accent-emerald-500"
              />
            </label>
          )}

          {/* Results list */}
          {activeTab === 'effects' ? (
            <div className="max-h-48 overflow-y-auto space-y-1 pr-0.5">
              {visibleEffects.length === 0 ? (
                <p className="text-[10px] text-slate-500 text-center py-3">
                  No se encontraron efectos para este filtro.
                </p>
              ) : (
                visibleEffects.map((entry) => (
                  <div
                    key={entry.operator.id}
                    className="p-1.5 rounded bg-[#131722] border border-slate-800/90 hover:border-emerald-500/35 flex items-start justify-between gap-2 transition-colors"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] font-medium text-slate-100 truncate">
                          {entry.operator.label}
                        </span>
                        <span
                          className={`text-[9px] px-1 py-0 rounded border shrink-0 ${
                            entry.tier === 'basic'
                              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                              : 'border-violet-500/30 bg-violet-500/10 text-violet-300'
                          }`}
                        >
                          {entry.tier === 'basic' ? 'Básico' : 'Avanzado'}
                        </span>
                      </div>
                      <p className="text-[10px] text-slate-400 leading-snug line-clamp-2 mt-0.5">
                        {entry.operator.description}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onAddEffect(entry.operator.id)}
                      className="shrink-0 inline-flex items-center gap-0.5 px-2 py-1 rounded bg-emerald-600/20 border border-emerald-500/40 text-[10px] font-medium text-emerald-200 hover:bg-emerald-600/35 cursor-pointer"
                      aria-label={`Añadir efecto ${entry.operator.label}`}
                    >
                      <Plus className="w-3 h-3" />
                      Añadir
                    </button>
                  </div>
                ))
              )}
            </div>
          ) : (
            <div className="max-h-48 overflow-y-auto space-y-1 pr-0.5">
              {visibleRecipes.length === 0 ? (
                <p className="text-[10px] text-slate-500 text-center py-3">
                  No hay recetas para esta categoría o búsqueda.
                </p>
              ) : (
                visibleRecipes.map((recipe) => (
                  <div
                    key={recipe.id}
                    className="p-1.5 rounded bg-[#131722] border border-slate-800/90 hover:border-violet-500/35 flex items-start justify-between gap-2 transition-colors"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] font-medium text-slate-100 truncate">
                          {recipe.name}
                        </span>
                        <span className="text-[9px] px-1 rounded bg-slate-800 text-slate-300 shrink-0">
                          {recipe.steps.length} {recipe.steps.length === 1 ? 'efecto' : 'efectos'}
                        </span>
                      </div>
                      <p className="text-[10px] text-slate-400 leading-snug mt-0.5">
                        {recipe.description}
                      </p>
                    </div>
                    {onApplyRecipe && (
                      <button
                        type="button"
                        onClick={() => onApplyRecipe(recipe.id)}
                        className="shrink-0 inline-flex items-center gap-0.5 px-2 py-1 rounded bg-violet-600/20 border border-violet-500/40 text-[10px] font-medium text-violet-200 hover:bg-violet-600/35 cursor-pointer"
                        aria-label={`Aplicar receta ${recipe.name}`}
                      >
                        <Wand2 className="w-3 h-3" />
                        Aplicar
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
