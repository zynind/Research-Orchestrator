import { nativeLanguageName, SYSTEM_LANGUAGE } from "@t3tools/client-runtime/locales";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { McpServerConfig } from "@t3tools/contracts/agentTools";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  defaultInstanceIdForDriver,
  ProviderDriverKind,
} from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { autoRouteChain, isSameModel, withWorkflowRoute } from "@t3tools/shared/usageLimits";
import { Link, useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ArrowUpIcon, XIcon } from "lucide-react";
import { useState } from "react";

import {
  useClientSettings,
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
  useUpdateEnvironmentSettings,
  updateClientSettings,
} from "../../hooks/useSettings";
import { useTheme } from "../../hooks/useTheme";
import { SUPPORTED_LOCALES } from "../../i18n/locales";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import {
  useEnvironmentProvidersIgnoringCheckedAt,
  useEnvironments,
} from "../../state/environments";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { RESEARCH_TOOLS } from "../research/research.logic";
import { ConnectAgentsRow, VersionRow } from "../research/ResearchUpdate";
import { useResearchEnvironmentId } from "../research/useResearchRuns";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import { NotificationSettings } from "./NotificationSettings";
import { ProviderAuthenticationSection } from "./ProviderAuthenticationSection";
import { ProviderSetupSection } from "./ProviderSetupSection";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingResetButton,
  SettingsLoadingNotice,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";

const AGENTS = [
  { driver: ProviderDriverKind.make("claudeAgent"), name: "Claude" },
  { driver: ProviderDriverKind.make("codex"), name: "Codex (ChatGPT)" },
  { driver: ProviderDriverKind.make("antigravity"), name: "Antigravity (Gemini)" },
];

/** All that research uses of the settings, on one page. Code mode shows every setting. */
export function ResearchSettingsPanel() {
  const environmentId = useResearchEnvironmentId();
  const { environments } = useEnvironments();
  const environment = environments.find((entry) => entry.environmentId === environmentId);
  const ready = environmentId !== null && environment?.serverConfig != null;
  return (
    <SettingsPageContainer>
      {ready ? (
        <>
          <ResearchAgents environmentId={environmentId} environmentLabel={environment.label} />
          <Models environmentId={environmentId} />
          <Tools environmentId={environmentId} />
        </>
      ) : (
        <SettingsLoadingNotice />
      )}
      <Preferences />
    </SettingsPageContainer>
  );
}

/** The agents research can use: found on the computer, or installed and signed in from here. */
export function ResearchAgents({
  environmentId,
  environmentLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const gt = useGT();
  const providers =
    useEnvironmentProvidersIgnoringCheckedAt().get(environmentId) ?? EMPTY_SERVER_PROVIDERS;
  return (
    <SettingsSection
      id="research-agents"
      title={gt`Agents`}
      description={gt`Sign in to at least two. They share the work, review each other, and take over when one reaches its usage limit.`}
    >
      {AGENTS.map(({ driver, name }) => (
        <Agent
          key={driver}
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          driver={driver}
          name={name}
          provider={providers.find(
            ({ instanceId }) => instanceId === defaultInstanceIdForDriver(driver),
          )}
        />
      ))}
    </SettingsSection>
  );
}

function Agent({
  environmentId,
  environmentLabel,
  driver,
  name,
  provider,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly driver: ProviderDriverKind;
  readonly name: string;
  readonly provider: ServerProvider | undefined;
}) {
  const gt = useGT();
  const [installing, setInstalling] = useState(false);
  const instanceId = defaultInstanceIdForDriver(driver);
  const configured = useEnvironmentSettings(
    environmentId,
    (settings) => settings.providerInstances[instanceId],
  );
  const persist = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const startInstall = useAtomCommand(serverEnvironment.startProviderInstall, {
    reportFailure: false,
  });
  const enable = async () => {
    const result = await persist({
      operation: "upsert",
      instanceId,
      instance: { ...(configured ?? { driver }), enabled: true },
    });
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not turn on ${{ name }}`,
        description: error instanceof Error ? error.message : gt`The settings update failed.`,
      });
    }
  };
  const title = (
    <span className="inline-flex items-center gap-2">
      <ProviderInstanceIcon driverKind={driver} displayName={name} size="compact" />
      {name}
    </span>
  );
  if (provider?.enabled && provider.installed) {
    return (
      <ProviderAuthenticationSection
        environmentId={environmentId}
        environmentLabel={environmentLabel}
        instanceId={instanceId}
        provider={provider}
        readOnly={false}
        title={title}
      />
    );
  }
  const off = provider === undefined || !provider.enabled;
  return (
    <SettingsRow
      title={title}
      description={off ? gt`Not in use.` : gt`Not installed on this computer.`}
      control={
        installing && !off ? undefined : (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              if (off) void enable();
              else {
                // What goes wrong shows in the section this opens.
                setInstalling(true);
                void startInstall({ environmentId, input: { instanceId } });
              }
            }}
          >
            {off ? <T>Use</T> : <T>Install</T>}
          </Button>
        )
      }
    >
      {installing && !off ? (
        <ProviderSetupSection
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          instanceId={instanceId}
          provider={provider}
          enabled
          readOnly={false}
          displayName={name}
          managedRuntime={driver === "antigravity"}
        />
      ) : null}
    </SettingsRow>
  );
}

/** The model of one role in research. The order of use takes over from it. */
function RoleModel({
  environmentId,
  title,
  saved,
  shown,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly saved: ModelSelection | null;
  /** The model the role has while none is saved. */
  readonly shown: ModelSelection;
  readonly onChange: (next: ModelSelection | null) => void;
}) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const providers =
    useEnvironmentProvidersIgnoringCheckedAt().get(environmentId) ?? EMPTY_SERVER_PROVIDERS;
  const entries = providerInstanceEntriesFor(providers, settings, null);
  const current = saved ?? shown;
  const provider = entries.find(({ instanceId }) => instanceId === saved?.instanceId);
  return (
    <SettingsRow
      title={title}
      description={gt`At its usage limit, the order above takes over.`}
      resetAction={
        saved === null ? null : (
          <SettingResetButton
            ariaLabel={gt`Choose automatically: ${{ role: title }}`}
            onClick={() => onChange(null)}
          />
        )
      }
      control={
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 sm:justify-end">
          <ProviderModelPicker
            environmentId={environmentId}
            activeInstanceId={current.instanceId}
            model={current.model}
            lockedProvider={null}
            instanceEntries={entries}
            modelOptionsByInstance={getCustomModelOptionsByInstance(
              settings,
              providers,
              current.instanceId,
              current.model,
            )}
            triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
            settingLabel={title}
            {...(saved === null ? { triggerLabel: gt`Automatic` } : {})}
            onInstanceModelChange={(instanceId, model) =>
              onChange(pickModelSelection(saved, instanceId, model))
            }
          />
          {saved === null || provider === undefined ? null : (
            <TraitsPicker
              provider={provider.driverKind}
              models={provider.models}
              model={saved.model}
              modelOptions={saved.options ?? []}
              allowPromptInjectedEffort={false}
              triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
              onModelOptionsChange={(options) =>
                onChange(createModelSelection(saved.instanceId, saved.model, options))
              }
            />
          )}
        </div>
      }
    />
  );
}

function Models({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const update = useUpdateEnvironmentSettings(environmentId);
  const providers =
    useEnvironmentProvidersIgnoringCheckedAt().get(environmentId) ?? EMPTY_SERVER_PROVIDERS;
  const entries = providerInstanceEntriesFor(providers, settings, null);
  const route = withWorkflowRoute(settings, providers);
  // One signed-in agent makes no chain, but it is still what the work runs on.
  const chain =
    route.autoRoutePool.length > 0
      ? autoRouteChain(route)
      : route.defaultModelSelection === null
        ? []
        : [route.defaultModelSelection];
  const available = entries.flatMap(({ instanceId, models }) => {
    const signedIn = providers.some(
      (provider) => provider.instanceId === instanceId && provider.auth.status === "authenticated",
    );
    return signedIn && models[0] ? [{ instanceId, model: models[0].slug }] : [];
  })[0];
  const save = (next: ReadonlyArray<ModelSelection>) =>
    update({
      autoRoutePool: next,
      // The default model comes first, so an order that starts with another one moves it too.
      ...(settings.defaultModelSelection === null ? {} : { defaultModelSelection: next[0]! }),
    });
  const put = (index: number, next: ModelSelection) => {
    if (chain.some((entry, other) => other !== index && isSameModel(entry, next))) return;
    save(
      index === chain.length
        ? [...chain, next]
        : chain.map((entry, other) => (other === index ? next : entry)),
    );
  };
  const picker = (index: number, current: ModelSelection, isNew: boolean) => (
    <ProviderModelPicker
      environmentId={environmentId}
      activeInstanceId={current.instanceId}
      model={current.model}
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={getCustomModelOptionsByInstance(
        settings,
        providers,
        current.instanceId,
        current.model,
      )}
      triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
      settingLabel={isNew ? gt`Add model` : gt`Model ${{ position: index + 1 }}`}
      {...(isNew ? { triggerLabel: gt`Add model` } : {})}
      onInstanceModelChange={(instanceId, model) =>
        put(index, pickModelSelection(isNew ? null : current, instanceId, model))
      }
    />
  );
  return (
    <SettingsSection id="research-models" title={gt`Models`}>
      <SettingsRow
        title={gt`Order of use`}
        description={
          settings.autoRoutePool.length === 0
            ? gt`Chosen automatically from the agents you are signed in to. Work starts with the first, and the next takes over at a usage limit.`
            : gt`Work starts with the first, and the next takes over at a usage limit. New Code threads use this order too.`
        }
        resetAction={
          settings.autoRoutePool.length > 0 ? (
            <SettingResetButton
              ariaLabel={gt`Choose models automatically`}
              onClick={() => update({ autoRoutePool: [] })}
            />
          ) : null
        }
        control={
          chain.length === 0 ? (
            // An account that bills per use is taken only when the person adds it.
            available === undefined ? (
              <span className="text-sm text-muted-foreground">
                <T>Sign in to an agent first.</T>
              </span>
            ) : (
              picker(0, available, true)
            )
          ) : (
            <ol className="flex min-w-0 flex-col items-start gap-1.5 sm:items-end">
              {chain.map((entry, index) => {
                const provider = entries.find((item) => item.instanceId === entry.instanceId);
                return (
                  <li
                    key={`${entry.instanceId}/${entry.model}`}
                    className="flex min-w-0 flex-wrap items-center gap-1.5 sm:justify-end"
                  >
                    {picker(index, entry, false)}
                    {provider ? (
                      <TraitsPicker
                        provider={provider.driverKind}
                        models={provider.models}
                        model={entry.model}
                        modelOptions={entry.options ?? []}
                        allowPromptInjectedEffort={false}
                        triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                        onModelOptionsChange={(options) =>
                          put(index, createModelSelection(entry.instanceId, entry.model, options))
                        }
                      />
                    ) : null}
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      disabled={index === 0}
                      aria-label={gt`Move ${{ model: entry.model }} up`}
                      onClick={() => save(chain.toSpliced(index - 1, 2, entry, chain[index - 1]!))}
                    >
                      <ArrowUpIcon />
                    </Button>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      disabled={chain.length === 1}
                      aria-label={gt`Remove ${{ model: entry.model }}`}
                      onClick={() => save(chain.toSpliced(index, 1))}
                    >
                      <XIcon />
                    </Button>
                  </li>
                );
              })}
              <li>{picker(chain.length, chain.at(-1)!, true)}</li>
            </ol>
          )
        }
      />
      {chain[0] === undefined ? null : (
        <>
          <RoleModel
            environmentId={environmentId}
            title={gt`Orchestrator`}
            saved={settings.workflowOrchestratorModel}
            shown={chain[0]}
            onChange={(workflowOrchestratorModel) => update({ workflowOrchestratorModel })}
          />
          <RoleModel
            environmentId={environmentId}
            title={gt`Paper writer`}
            saved={settings.workflowWriterModel}
            shown={chain[0]}
            onChange={(workflowWriterModel) => update({ workflowWriterModel })}
          />
        </>
      )}
    </SettingsSection>
  );
}

/** Saved before the server's sign-in needed a client, so that adding it again gives it one. */
const lacksClient = (saved: McpServerConfig, config: McpServerConfig) =>
  config.transport.type === "http" &&
  config.transport.oauth !== undefined &&
  saved.transport.type === "http" &&
  saved.transport.url === config.transport.url &&
  saved.transport.oauth === undefined;

function Tools({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const navigate = useNavigate();
  const servers = useEnvironmentSettings(environmentId, (settings) => settings.mcpServers);
  const update = useUpdateEnvironmentSettings(environmentId);
  const row = (
    name: string,
    config: McpServerConfig,
    title: string,
    description: string,
    signsIn: boolean,
  ) => (
    <SettingsRow
      title={title}
      description={description}
      control={
        servers[name]?.enabled && !lacksClient(servers[name], config) ? (
          <Button size="sm" variant="ghost" render={<Link to="/settings/tools" />}>
            <T>Manage</T>
          </Button>
        ) : (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              update({
                mcpServers: {
                  [name]:
                    servers[name] && !lacksClient(servers[name], config)
                      ? { ...servers[name], enabled: true }
                      : config,
                },
              });
              if (signsIn) void navigate({ to: "/settings/tools" });
            }}
          >
            <T>Add</T>
          </Button>
        )
      }
    />
  );
  return (
    <SettingsSection
      id="research-tools"
      title={gt`Tools`}
      headerAction={
        <Button size="sm" variant="ghost" render={<Link to="/settings/tools" />}>
          <T>All tools</T>
        </Button>
      }
    >
      {row(
        RESEARCH_TOOLS.undermind.name,
        RESEARCH_TOOLS.undermind.config,
        "Undermind",
        gt`Finds papers for the literature review. Without it the agents search the web.`,
        true,
      )}
      {row(
        RESEARCH_TOOLS.colab.name,
        RESEARCH_TOOLS.colab.config,
        "Google Colab",
        gt`Only needed to run experiments in Google Colab.`,
        false,
      )}
      <ConnectAgentsRow />
    </SettingsSection>
  );
}

function Preferences() {
  const gt = useGT();
  const { appearanceMode, setAppearanceMode } = useTheme();
  const stored = useClientSettings((settings) => settings.language);
  const language = SUPPORTED_LOCALES.includes(stored) ? stored : SYSTEM_LANGUAGE;
  const modes = {
    system: gt({ context: "appearance mode" })`System`,
    light: gt({ context: "appearance mode" })`Light`,
    dark: gt({ context: "appearance mode" })`Dark`,
  };
  const languageName = (value: string) =>
    value === SYSTEM_LANGUAGE ? gt`System default` : nativeLanguageName(value);
  return (
    <SettingsSection id="research-preferences" title={gt`Preferences`}>
      <NotificationSettings
        title={gt`Notifications`}
        description={gt`When research needs your decision, finishes, or stops. Works while this app is open.`}
      />
      <SettingsRow
        title={gt`Appearance`}
        control={
          <Select
            value={appearanceMode}
            onValueChange={(value) => {
              if (value !== null) setAppearanceMode(value);
            }}
          >
            <SelectTrigger size="sm" className="w-full sm:w-56" aria-label={gt`Appearance`}>
              <SelectValue>{modes[appearanceMode]}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {(["system", "light", "dark"] as const).map((mode) => (
                <SelectItem hideIndicator key={mode} value={mode}>
                  {modes[mode]}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        title={gt`Language`}
        control={
          <Select
            value={language}
            onValueChange={(value) => {
              if (value) void updateClientSettings({ language: value });
            }}
          >
            <SelectTrigger size="sm" className="w-full sm:w-56" aria-label={gt`Language`}>
              <SelectValue>{languageName(language)}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {[SYSTEM_LANGUAGE, ...SUPPORTED_LOCALES].map((value) => (
                <SelectItem hideIndicator key={value} value={value}>
                  {languageName(value)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <VersionRow />
    </SettingsSection>
  );
}
