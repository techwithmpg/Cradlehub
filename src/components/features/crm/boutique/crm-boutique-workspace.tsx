"use client";

import { useCallback, useContext, useMemo, useState } from "react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { CrmStatCard } from "@/components/features/crm/shared/crm-cards";
import { CrmModuleTabs } from "@/components/features/crm/shared/crm-module-tabs";
import {
  CrmTabPanel,
  WorkspaceNotice,
} from "@/components/features/crm/shared/crm-workspace-primitives";
import type { BoutiqueCategoryId } from "@/lib/public/boutique-catalog";
import {
  CRM_BOUTIQUE_TABS,
  type CrmBoutiqueTabId,
  type CrmBoutiqueWorkspaceData,
} from "@/lib/boutique/crm-boutique-model";
import { BoutiqueBranchAssignmentTab } from "./boutique-branch-assignment-tab";
import { BoutiqueCategoriesCollectionsTab } from "./boutique-categories-collections-tab";
import { BoutiqueGiftCardsTab } from "./boutique-gift-cards-tab";
import { BoutiqueOrdersTab } from "./boutique-orders-tab";
import { BoutiqueProductsTab } from "./boutique-products-tab";
import { BoutiqueSettingsTab } from "./boutique-settings-tab";
import { BoutiqueStockTab } from "./boutique-stock-tab";

export function CrmBoutiqueWorkspace({
  data,
  initialTab = "products",
}: {
  data: CrmBoutiqueWorkspaceData;
  initialTab?: CrmBoutiqueTabId;
}) {
  const appRouter = useContext(AppRouterContext);
  const [activeTab, setActiveTab] = useState<CrmBoutiqueTabId>(initialTab);
  const [selectedCategory, setSelectedCategory] = useState<BoutiqueCategoryId>("all");

  const handleMutated = useCallback(() => {
    appRouter?.refresh();
  }, [appRouter]);

  const syncTabUrl = useCallback((nextTab: CrmBoutiqueTabId) => {
    if (typeof window === "undefined") return;
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("tab", nextTab);
      window.history.replaceState(null, "", url.toString());
    } catch {
      // Ignore synthetic location errors in non-browser tests
    }
  }, []);

  const handleTabChange = useCallback(
    (nextKey: string) => {
      const matched = CRM_BOUTIQUE_TABS.find((tab) => tab.key === nextKey);
      if (!matched) return;
      setActiveTab(matched.key);
      syncTabUrl(matched.key);
    },
    [syncTabUrl]
  );

  const handleDrillDownCategory = useCallback(
    (categoryId: BoutiqueCategoryId) => {
      setSelectedCategory(categoryId);
      setActiveTab("products");
      syncTabUrl("products");
    },
    [syncTabUrl]
  );

  const liveOrders = useMemo(() => data.liveOrders ?? [], [data.liveOrders]);
  const liveGiftRequests = useMemo(() => data.liveGiftRequests ?? [], [data.liveGiftRequests]);
  const liveVouchers = useMemo(() => data.liveVouchers ?? [], [data.liveVouchers]);
  const financialAccounts = useMemo(() => data.financialAccounts ?? [], [data.financialAccounts]);

  const pendingPickupsCount = useMemo(
    () =>
      liveOrders.filter(
        (o) => o.paymentStatus === "unpaid" && (o.status === "pending_pickup" || o.status === "ready_for_pickup")
      ).length,
    [liveOrders]
  );

  const moduleTabs = useMemo(
    () =>
      CRM_BOUTIQUE_TABS.map((tab) => {
        let count: number | undefined;
        if (tab.key === "products") count = data.overview.totalSkus;
        else if (tab.key === "categories") count = data.categories.length;
        else if (tab.key === "gift-cards") count = liveGiftRequests.filter((r) => r.status === "pending_issuance").length || liveVouchers.length || data.overview.giftOptionsCount;
        else if (tab.key === "orders") count = liveOrders.length;
        else if (tab.key === "branches") count = data.branches.length;

        return {
          key: tab.key,
          label: tab.label,
          count,
          id: `boutique-tab-${tab.key}`,
          controls: `boutique-panel-${tab.key}`,
        };
      }),
    [data.branches.length, data.categories.length, data.overview.giftOptionsCount, data.overview.totalSkus, liveGiftRequests, liveOrders.length, liveVouchers.length]
  );

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <CrmStatCard compact title="Catalog SKUs" value={data.overview.totalSkus} tone="success" />
        <CrmStatCard
          compact
          title="Retail & Kit SKUs"
          value={data.overview.physicalSkus}
          tone="neutral"
        />
        <CrmStatCard
          compact
          title="Pending Pickups"
          value={pendingPickupsCount}
          tone={pendingPickupsCount > 0 ? "warning" : "info"}
        />
        <CrmStatCard
          compact
          title="Pickup Branches"
          value={data.overview.activeBranchesCount}
          tone="success"
        />
        <CrmStatCard
          compact
          title="Ledger Status"
          value={data.operationalCapabilities.paymentsEnabled ? "Operational" : "Locked"}
          tone={data.operationalCapabilities.paymentsEnabled ? "success" : "warning"}
        />
      </div>

      {data.notices.branchLoadError ? (
        <WorkspaceNotice tone="warning" title="Live branch directory unavailable">
          <p className="m-0 text-xs">{data.notices.branchLoadError}</p>
        </WorkspaceNotice>
      ) : null}

      <CrmModuleTabs
        tabs={moduleTabs}
        activeKey={activeTab}
        onChange={handleTabChange}
        ariaLabel="Boutique Management sections"
      />

      <CrmTabPanel
        id="boutique-panel-products"
        labelledBy="boutique-tab-products"
        active={activeTab === "products"}
      >
        <BoutiqueProductsTab
          items={data.catalog}
          selectedCategory={selectedCategory}
          onCategoryChange={setSelectedCategory}
          canApproveCatalogChanges={data.canApproveCatalogChanges}
          onMutated={handleMutated}
        />
      </CrmTabPanel>

      <CrmTabPanel
        id="boutique-panel-categories"
        labelledBy="boutique-tab-categories"
        active={activeTab === "categories"}
      >
        <BoutiqueCategoriesCollectionsTab
          categories={data.categories}
          collections={data.collections}
          onDrillDownCategory={handleDrillDownCategory}
        />
      </CrmTabPanel>

      <CrmTabPanel
        id="boutique-panel-gift-cards"
        labelledBy="boutique-tab-gift-cards"
        active={activeTab === "gift-cards"}
      >
        <BoutiqueGiftCardsTab
          overview={data.giftCards}
          branches={data.branches}
          currentBranchId={data.currentBranchId}
          initialVouchers={liveVouchers}
          initialGiftRequests={liveGiftRequests}
          financialAccounts={financialAccounts}
          onMutated={handleMutated}
        />
      </CrmTabPanel>

      <CrmTabPanel
        id="boutique-panel-orders"
        labelledBy="boutique-tab-orders"
        active={activeTab === "orders"}
      >
        <BoutiqueOrdersTab
          branches={data.branches}
          currentBranchId={data.currentBranchId}
          catalog={data.catalog}
          stockMatrix={data.stockMatrix}
          initialOrders={liveOrders}
          financialAccounts={financialAccounts}
          conciergeStorageKey={data.governance.conciergeStorageKey}
          onOrdersChanged={handleMutated}
        />
      </CrmTabPanel>

      <CrmTabPanel
        id="boutique-panel-stock"
        labelledBy="boutique-tab-stock"
        active={activeTab === "stock"}
      >
        <BoutiqueStockTab
          rows={data.stockMatrix}
          currentBranchId={data.currentBranchId}
          onMutated={handleMutated}
        />
      </CrmTabPanel>

      <CrmTabPanel
        id="boutique-panel-branches"
        labelledBy="boutique-tab-branches"
        active={activeTab === "branches"}
      >
        <BoutiqueBranchAssignmentTab
          branches={data.branches}
          catalog={data.catalog}
          stockMatrix={data.stockMatrix}
          currentBranchName={data.currentBranchName}
          totalSkus={data.overview.totalSkus}
          onMutated={handleMutated}
        />
      </CrmTabPanel>

      <CrmTabPanel
        id="boutique-panel-settings"
        labelledBy="boutique-tab-settings"
        active={activeTab === "settings"}
      >
        <BoutiqueSettingsTab data={data} />
      </CrmTabPanel>
    </div>
  );
}
