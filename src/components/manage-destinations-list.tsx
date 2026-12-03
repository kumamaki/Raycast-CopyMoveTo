import { Action, ActionPanel, Icon, Keyboard, List, Toast, showInFinder, showToast } from "@raycast/api";
import { showFailureToast, usePromise } from "@raycast/utils";

import DestinationForm from "../destination-form";
import { sortDestinations } from "../domain/destination";
import type { ImportFormat } from "../domain/import";
import { destinationRepo } from "../repo/destination";
import { exportDestinations } from "../services/destination-export";
import DestinationActions from "./destination-actions";
import { ImportDestinationsForm } from "./import-destinations";

const exportFormats = ["csv", "json"] as const;

export function ManageDestinationsList() {
  const { data, error, isLoading, revalidate } = usePromise(destinationRepo.list);
  const destinations = sortDestinations(data ?? []);

  async function reload() {
    await revalidate();
  }

  async function exportAll(format: ImportFormat) {
    try {
      const current = sortDestinations(await destinationRepo.list());
      const path = await exportDestinations(current, format);
      await showToast({
        style: Toast.Style.Success,
        title: `Exported ${current.length} ${current.length === 1 ? "destination" : "destinations"}`,
        message: path,
        primaryAction: { title: "Show in Finder", onAction: () => showInFinder(path) },
      });
    } catch (error) {
      await showFailureToast(error, { title: "Could not export destinations" });
    }
  }

  const libraryActions = (
    <ActionPanel.Section>
      <Action.Push
        title="Add New Destination"
        icon={Icon.Plus}
        shortcut={Keyboard.Shortcut.Common.New}
        target={<DestinationForm onSaved={reload} />}
      />
      <Action.Push
        title="Import Destinations"
        icon={Icon.Download}
        shortcut={{ modifiers: ["cmd", "shift"], key: "i" }}
        target={<ImportDestinationsForm onImported={reload} />}
      />
      {exportFormats.map((format) => (
        <Action
          key={format}
          title={`Export Destinations to ${format.toUpperCase()}`}
          icon={Icon.Upload}
          onAction={() => exportAll(format)}
        />
      ))}
    </ActionPanel.Section>
  );

  const emptyActions = error ? (
    <ActionPanel>
      <Action title="Reload Destinations" icon={Icon.ArrowClockwise} onAction={reload} />
    </ActionPanel>
  ) : (
    <ActionPanel>{libraryActions}</ActionPanel>
  );

  return (
    <List
      isLoading={isLoading}
      navigationTitle="Manage Destinations"
      searchBarPlaceholder="Search names, paths, and keywords"
      actions={emptyActions}
    >
      {destinations.length === 0 && !isLoading ? (
        <List.EmptyView
          icon={error ? Icon.Warning : Icon.Folder}
          title={error ? "Could Not Load Destinations" : "No Destinations Yet"}
          description={error?.message ?? "Add a destination or import a CSV or JSON file."}
          actions={emptyActions}
        />
      ) : (
        destinations.map((destination) => (
          <List.Item
            key={destination.id}
            id={destination.id}
            icon={Icon.Folder}
            title={destination.name}
            subtitle={destination.path}
            keywords={[destination.path, ...destination.keywords]}
            accessories={[
              ...(destination.copy ? [{ tag: "Copy" }] : []),
              ...(destination.move ? [{ tag: "Move" }] : []),
              ...(destination.pinned ? [{ icon: Icon.Star, tooltip: "Pinned" }] : []),
            ]}
            actions={
              <ActionPanel>
                <ActionPanel.Section>
                  <DestinationActions destination={destination} onChanged={reload} />
                </ActionPanel.Section>
                {libraryActions}
              </ActionPanel>
            }
          />
        ))
      )}
    </List>
  );
}
