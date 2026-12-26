import { useAtomValue } from "@effect/atom-react";
import {
  heldProviderOrder,
  orderByProviderOrder,
  type PendingProviderOrder,
  settleProviderOrder,
  supportsAccountRouter,
} from "@t3tools/client-runtime/account-router";
import { moveProviderByStep } from "@t3tools/client-runtime/account-router-rows";
import { providerInstanceName } from "@t3tools/client-runtime/provider-instance-settings";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { useAtomCommand } from "../../state/use-atom-command";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { SettingsSection } from "./components/SettingsSection";

/** The manual provider order the account router falls back to, for one environment. */
export function ProviderOrderSection(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}) {
  const gt = useGT();
  const config = useAtomValue(environmentServerConfigsAtom).get(props.environmentId);
  const canManage = useEnvironmentScope(props.environmentId, AuthProvidersManageScope);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, "provider order update");
  const [pending, setPending] = useState<PendingProviderOrder | null>(null);
  if (!config || !canManage || !supportsAccountRouter(config.environment.capabilities)) return null;
  const { providerOrder: savedOrder, providerInstances } = config.settings;
  const held = heldProviderOrder(pending, savedOrder);
  // Dropped during render so a stale order never outlives the save it was for.
  if (pending !== null && held === null) setPending(null);
  const providerOrder = held ?? savedOrder;
  const ids = config.providers.map((provider) => provider.instanceId);
  if (ids.length < 2) return null;
  const rows = orderByProviderOrder(ids, providerOrder, (id) => id);
  const move = async (id: ProviderInstanceId, step: -1 | 1) => {
    const order = moveProviderByStep({ providerOrder, knownIds: ids, listedIds: ids, id, step });
    if (!order) return;
    const mine = { order, saved: false };
    setPending(mine);
    const result = await updateSettings({
      environmentId: props.environmentId,
      input: { patch: { providerOrder: order } },
    });
    setPending((current) => settleProviderOrder(current, mine, result._tag === "Success"));
  };
  return (
    <SettingsSection title={gt`Account order: ${{ environment: props.label }}`} separated>
      {rows.map((id, index) => {
        const provider = config.providers.find((candidate) => candidate.instanceId === id);
        const instance = providerInstances[id];
        const name = instance
          ? providerInstanceName(instance)
          : (provider?.displayName ?? String(id));
        return (
          <ListRowLayout
            key={id}
            label={name}
            accessory={
              <View className="flex-row gap-1">
                <OrderButton
                  icon="chevron.up"
                  label={gt`Move ${{ provider: name }} up`}
                  disabled={index === 0}
                  onPress={() => void move(id, -1)}
                />
                <OrderButton
                  icon="chevron.down"
                  label={gt`Move ${{ provider: name }} down`}
                  disabled={index === rows.length - 1}
                  onPress={() => void move(id, 1)}
                />
              </View>
            }
          />
        );
      })}
    </SettingsSection>
  );
}

function OrderButton(props: {
  readonly icon: "chevron.up" | "chevron.down";
  readonly label: string;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityLabel={props.label}
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled }}
      className={props.disabled ? "p-2 opacity-30" : "p-2 active:opacity-60"}
      disabled={props.disabled}
      onPress={props.onPress}
    >
      <SymbolView name={props.icon} size={16} tintColorClassName="accent-icon" />
    </Pressable>
  );
}
