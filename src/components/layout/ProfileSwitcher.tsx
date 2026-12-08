import React, { useState } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import * as Dialog from '@radix-ui/react-dialog';
import { User, Users, Plus, Check, ChevronDown, X, Trash2 } from 'lucide-react';
import { usePortfolioStore } from '@/lib/stores/usePortfolioStore';

interface ProfileSwitcherProps {
  compact?: boolean;
}

export const ProfileSwitcher: React.FC<ProfileSwitcherProps> = ({ compact = false }) => {
  const profiles = usePortfolioStore((s) => s.profiles);
  const activeProfileId = usePortfolioStore((s) => s.activeProfileId);
  const switchProfile = usePortfolioStore((s) => s.switchProfile);
  const createProfile = usePortfolioStore((s) => s.createProfile);
  const deleteProfile = usePortfolioStore((s) => s.deleteProfile);

  const [modalOpen, setModalOpen] = useState(false);
  const [newProfileName, setNewProfileName] = useState('');
  const [newProfileColor, setNewProfileColor] = useState('#10B981');

  const activeProfile = profiles.find((p) => p.id === activeProfileId) || profiles[0];
  const isConsolidated = activeProfileId === 'consolidated';

  const colorOptions = [
    { label: 'Indigo', hex: '#6366F1' },
    { label: 'Emerald', hex: '#10B981' },
    { label: 'Amber', hex: '#F59E0B' },
    { label: 'Rose', hex: '#F43F5E' },
    { label: 'Cyan', hex: '#06B6D4' },
    { label: 'Purple', hex: '#A855F7' },
  ];

  const handleCreate = async () => {
    if (!newProfileName.trim()) return;
    await createProfile(newProfileName.trim(), newProfileColor);
    setNewProfileName('');
    setModalOpen(false);
  };

  return (
    <>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          {compact ? (
            <button
              type="button"
              aria-label={`Aktivní profil: ${isConsolidated ? 'Konsolidovaný pohled' : activeProfile?.name || 'Profil'}`}
              className="w-10 h-10 mx-auto rounded-xl border border-slate-800 bg-slate-900/70 hover:bg-slate-800 flex items-center justify-center transition-colors"
            >
              <div
                className="w-6 h-6 rounded-full flex items-center justify-center font-bold text-[10px] text-white shrink-0 shadow-sm"
                style={{ backgroundColor: isConsolidated ? '#6366F1' : activeProfile?.avatarColor || '#6366F1' }}
              >
                {isConsolidated ? <Users className="w-3.5 h-3.5" /> : (activeProfile?.name || 'P').slice(0, 2).toUpperCase()}
              </div>
            </button>
          ) : (
            <button
              type="button"
              className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl border border-slate-800 bg-slate-900/60 hover:bg-slate-800/80 hover:border-slate-700 transition-all text-xs"
            >
              <div className="flex items-center gap-2 min-w-0">
                <div
                  className="w-6 h-6 rounded-full flex items-center justify-center font-bold text-[10px] text-white shrink-0 shadow-sm"
                  style={{ backgroundColor: isConsolidated ? '#6366F1' : activeProfile?.avatarColor || '#6366F1' }}
                >
                  {isConsolidated ? <Users className="w-3.5 h-3.5" /> : (activeProfile?.name || 'P').slice(0, 2).toUpperCase()}
                </div>
                <span className="font-semibold text-slate-200 truncate">
                  {isConsolidated ? 'Konsolidovaný pohled' : activeProfile?.name || 'Výchozí portfolio'}
                </span>
              </div>
              <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            </button>
          )}
        </DropdownMenu.Trigger>

        <DropdownMenu.Portal>
          <DropdownMenu.Content
            side={compact ? 'right' : 'bottom'}
            align="start"
            sideOffset={8}
            className="z-50 w-64 rounded-2xl bg-slate-900 border border-slate-800 p-2 shadow-2xl backdrop-blur-xl animate-in fade-in-0 zoom-in-95"
          >
            <div className="px-2.5 py-1.5 text-[10px] font-mono uppercase tracking-wider text-slate-500">
              Přepnout portfolio / profil
            </div>

            <div className="flex flex-col gap-1">
              {profiles.map((p) => (
                <div key={p.id} className="flex items-center justify-between group rounded-xl hover:bg-slate-800/70">
                  <DropdownMenu.Item
                    onClick={() => switchProfile(p.id)}
                    className="flex-1 min-w-0 flex items-center justify-between gap-2 px-2.5 py-2 text-xs cursor-pointer outline-none transition-colors"
                  >
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      <div
                        className="w-6 h-6 rounded-full flex items-center justify-center font-bold text-[11px] text-white shrink-0"
                        style={{ backgroundColor: p.avatarColor }}
                      >
                        {p.name.slice(0, 2).toUpperCase()}
                      </div>
                      <div className="text-left min-w-0 flex-1">
                        <span className="font-medium text-slate-200 block truncate">{p.name}</span>
                        <span className="text-[10px] text-slate-500 font-mono block truncate">
                          {p.isDefault ? 'Výchozí profil' : 'Oddělený profil'}
                        </span>
                      </div>
                    </div>
                    {activeProfileId === p.id && <Check className="w-4 h-4 text-indigo-400 shrink-0" />}
                  </DropdownMenu.Item>

                  {!p.isDefault && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (confirm(`Opravdu chcete smazat profil "${p.name}" a všechny jeho pozice?`)) {
                          deleteProfile(p.id);
                        }
                      }}
                      className="p-1.5 mr-1.5 text-slate-500 hover:text-rose-400 opacity-0 group-hover:opacity-100 transition-opacity"
                      title="Smazat profil"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))}

              <DropdownMenu.Item
                onClick={() => switchProfile('consolidated')}
                className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-xs cursor-pointer hover:bg-slate-800 outline-none transition-colors border-t border-slate-800/80 mt-1 pt-2 min-w-0"
              >
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <div className="w-6 h-6 rounded-full bg-indigo-600 flex items-center justify-center text-white shrink-0 shadow-sm">
                    <Users className="w-3.5 h-3.5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <span className="font-semibold text-indigo-300 block truncate">Všechny profily (Společně)</span>
                    <span className="text-[10px] text-slate-500 font-mono block truncate">Konsolidovaný přehled</span>
                  </div>
                </div>
                {isConsolidated && <Check className="w-4 h-4 text-indigo-400 shrink-0" />}
              </DropdownMenu.Item>
            </div>

            <DropdownMenu.Separator className="h-px bg-slate-800 my-2" />

            <DropdownMenu.Item
              onClick={() => setModalOpen(true)}
              className="flex items-center gap-2 px-2.5 py-1.5 rounded-xl text-xs text-indigo-400 hover:text-indigo-300 hover:bg-indigo-950/30 cursor-pointer outline-none transition-colors"
            >
              <Plus className="w-4 h-4" />
              <span className="font-medium">Přidat další profil</span>
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>

      <Dialog.Root open={modalOpen} onOpenChange={setModalOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm animate-in fade-in" />
          <Dialog.Content className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-50 w-[calc(100%-2rem)] max-w-sm max-h-[90vh] overflow-y-auto p-6 rounded-3xl bg-slate-900 border border-slate-800 shadow-2xl animate-in fade-in zoom-in-95">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <Dialog.Title className="text-sm font-bold text-slate-100 flex items-center gap-2">
                <User className="w-4 h-4 text-indigo-400" />
                <span>Nový uživatelský profil</span>
              </Dialog.Title>
              <button type="button" onClick={() => setModalOpen(false)} className="text-slate-400 hover:text-white p-1">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="my-4 flex flex-col gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1">Název profilu:</label>
                <input
                  type="text"
                  placeholder="např. Rodina, Děti, Firma s.r.o."
                  value={newProfileName}
                  onChange={(e) => setNewProfileName(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-100 focus:outline-none focus:border-indigo-500 font-medium"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1">Barva avatara:</label>
                <div className="flex items-center gap-2">
                  {colorOptions.map((c) => (
                    <button
                      key={c.hex}
                      type="button"
                      onClick={() => setNewProfileColor(c.hex)}
                      className={`w-7 h-7 rounded-full transition-transform ${
                        newProfileColor === c.hex ? 'scale-110 ring-2 ring-white' : 'opacity-80 hover:opacity-100'
                      }`}
                      style={{ backgroundColor: c.hex }}
                    />
                  ))}
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="px-3 py-1.5 rounded-xl text-xs font-medium text-slate-400 hover:text-white"
              >
                Zrušit
              </button>
              <button
                type="button"
                onClick={handleCreate}
                disabled={!newProfileName.trim()}
                className="px-4 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-semibold shadow-md"
              >
                Vytvořit profil
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
};
