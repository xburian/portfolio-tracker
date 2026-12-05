import { create } from 'zustand';
import { db, isDbAuthWriteAllowed } from '@/lib/db';
import { CashflowSnapshot, ExpenseCategory, SalaryConfig } from '@/types/budget';
import { BudgetService } from '@/lib/services/budgetService';
import { ServerSyncService } from '@/lib/services/serverSyncService';

interface BudgetState {
  profileId: string;
  isConsolidatedReadOnly: boolean;
  salaryConfig: SalaryConfig;
  expenses: ExpenseCategory[];
  isLoading: boolean;

  initBudget: (profileId?: string) => Promise<void>;
  updateSalaryConfig: (partial: Partial<SalaryConfig>) => Promise<void>;
  addExpenseCategory: (expense: Omit<ExpenseCategory, 'id' | 'profileId'>) => Promise<void>;
  updateExpenseCategory: (id: string, partial: Partial<ExpenseCategory>) => Promise<void>;
  deleteExpenseCategory: (id: string) => Promise<void>;
  resetStore: () => void;

  getCashflowSnapshot: () => CashflowSnapshot;
}

export function createEmptySalaryConfig(profileId: string): SalaryConfig {
  return {
    profileId,
    baseMonthlyNetSalaryCZK: 0,
    paydayDayOfMonth: 15,
    annualIncreasePercentage: 0,
    increaseMonth: 1,
    bonuses: [],
    updatedAt: new Date().toISOString(),
  };
}

export const useBudgetStore = create<BudgetState>((set, get) => ({
  profileId: '',
  isConsolidatedReadOnly: false,
  salaryConfig: createEmptySalaryConfig(''),
  expenses: [],
  isLoading: false,

  resetStore: () => {
    set({
      profileId: '',
      isConsolidatedReadOnly: false,
      salaryConfig: createEmptySalaryConfig(''),
      expenses: [],
      isLoading: false,
    });
  },

  initBudget: async (profileId?: string) => {
    if (!profileId || !isDbAuthWriteAllowed()) return;

    set({ isLoading: true, profileId });
    try {
      if (profileId === 'consolidated') {
        // Aggregate all profiles' salary & expenses read-only; never write profileId='consolidated'
        const [allSalaries, allExpenses] = await Promise.all([
          db.salaryConfigs.toArray(),
          db.expenseCategories.toArray(),
        ]);

        const aggregatedSalary: SalaryConfig = {
          profileId: 'consolidated',
          baseMonthlyNetSalaryCZK: allSalaries.reduce(
            (sum, s) => sum + (s.baseMonthlyNetSalaryCZK || 0),
            0
          ),
          paydayDayOfMonth: allSalaries[0]?.paydayDayOfMonth || 15,
          annualIncreasePercentage: allSalaries[0]?.annualIncreasePercentage || 0,
          increaseMonth: allSalaries[0]?.increaseMonth || 1,
          bonuses: allSalaries.flatMap((s) => s.bonuses || []),
          updatedAt: new Date().toISOString(),
        };

        set({
          profileId: 'consolidated',
          isConsolidatedReadOnly: true,
          salaryConfig: aggregatedSalary,
          expenses: allExpenses,
          isLoading: false,
        });
        return;
      }

      let didCreateSalary = false;
      let salary = await db.salaryConfigs.get(profileId);
      if (!salary) {
        salary = createEmptySalaryConfig(profileId);
        await db.salaryConfigs.put(salary);
        didCreateSalary = true;
      }

      const expList = await db.expenseCategories.where('profileId').equals(profileId).toArray();

      set({
        profileId,
        isConsolidatedReadOnly: false,
        salaryConfig: salary,
        expenses: expList,
        isLoading: false,
      });

      if (didCreateSalary) {
        ServerSyncService.pushToBackend().catch(console.warn);
      }
    } catch (err) {
      console.error('Failed to load budget from Dexie:', err);
      set({ isLoading: false });
    }
  },

  updateSalaryConfig: async (partial) => {
    const { salaryConfig, profileId, isConsolidatedReadOnly } = get();
    if (!profileId || isConsolidatedReadOnly || profileId === 'consolidated') return;

    const updated: SalaryConfig = {
      ...salaryConfig,
      ...partial,
      profileId,
      updatedAt: new Date().toISOString(),
    };
    await db.salaryConfigs.put(updated);
    set({ salaryConfig: updated });
    ServerSyncService.pushToBackend().catch(console.warn);
  },

  addExpenseCategory: async (expense) => {
    const { profileId, expenses, isConsolidatedReadOnly } = get();
    if (!profileId || isConsolidatedReadOnly || profileId === 'consolidated') return;

    const newId = `exp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const newCategory: ExpenseCategory = {
      ...expense,
      id: newId,
      profileId,
    };
    await db.expenseCategories.put(newCategory);
    set({ expenses: [...expenses, newCategory] });
    ServerSyncService.pushToBackend().catch(console.warn);
  },

  updateExpenseCategory: async (id, partial) => {
    const { expenses, isConsolidatedReadOnly, profileId } = get();
    if (!profileId || isConsolidatedReadOnly || profileId === 'consolidated') return;

    const updated = expenses.map((e) => (e.id === id ? { ...e, ...partial } : e));
    const target = updated.find((e) => e.id === id);
    if (target) {
      await db.expenseCategories.put(target);
    }
    set({ expenses: updated });
    ServerSyncService.pushToBackend().catch(console.warn);
  },

  deleteExpenseCategory: async (id) => {
    const { expenses, isConsolidatedReadOnly, profileId } = get();
    if (!profileId || isConsolidatedReadOnly || profileId === 'consolidated') return;

    await db.expenseCategories.delete(id);
    set({ expenses: expenses.filter((e) => e.id !== id) });
    ServerSyncService.pushToBackend().catch(console.warn);
  },

  getCashflowSnapshot: () => {
    const { salaryConfig, expenses } = get();
    return BudgetService.calculateCashflowSnapshot(salaryConfig, expenses);
  },
}));
