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
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";

/** apps/mobile's manual provider order, which the account router falls back to. */
export function ProviderOrderSection(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}) {
  const m = useMessages();
  const theme = useTheme();
  const config = useAtomValue(serverEnvironment.configValueAtom(props.environmentId));
  const canManage = useEnvironmentScope(props.environmentId, AuthProvidersManageScope);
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
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
      environmentId: props.environmentId,
      input: { patch: { providerOrder: order } },
    });
    setPending((current) => settleProviderOrder(current, mine, result._tag === "Success"));
  };
  const button = (icon: string, label: string, disabled: boolean, onPress: () => void) => (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityTitle={label}
      layout={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}
    >
      <Icon name={icon} size={16} color={disabled ? theme.iconSubtle : theme.icon} />
    </Pressable>
  );
  return (
    <GroupedSection title={m(msg`Account order: ${{ environment: props.label }}`)} separated>
      {rows.map((id, index) => {
        const instance = providerInstances[id];
        const name = instance
          ? providerInstanceName(instance)
          : (config.providers.find((candidate) => candidate.instanceId === id)?.displayName ??
            String(id));
        return (
          <View
            key={id}
            layout={{ flexDirection: "row", alignItems: "center", paddingLeft: 16, minHeight: 48 }}
          >
            <Text fontSize={16} color={theme.foreground} numberOfLines={1} layout={{ flex: 1 }}>
              {name}
            </Text>
            {button("chevron.up", m(msg`Move ${{ provider: name }} up`), index === 0, () => {
              void move(id, -1);
            })}
            {button(
              "chevron.down",
              m(msg`Move ${{ provider: name }} down`),
              index === rows.length - 1,
              () => {
                void move(id, 1);
              },
            )}
          </View>
        );
      })}
    </GroupedSection>
  );
}
