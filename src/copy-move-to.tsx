import {
  Action,
  ActionPanel,
  Alert,
  Icon,
  List,
  Toast,
  closeMainWindow,
  confirmAlert,
  getPreferenceValues,
  showToast,
} from "@raycast/api";
import { showFailureToast, usePromise } from "@raycast/utils";

import DestinationActions from "./components/destination-actions";
import DestinationForm from "./destination-form";
import type { Destination } from "./domain/destination";
import { destinationRepo } from "./repo/destination";
import { transferSelection } from "./services/file-selection-transfer";
import { getFinderSelection } from "./services/finder-selection";

interface CopyMoveToProps {
  mode: "copy" | "move";
}

export default function CopyMoveTo({ mode }: CopyMoveToProps) {
  const preferences = getPreferenceValues<Preferences>();
  const isMove = mode === "move";
  const { data, isLoading, revalidate } = usePromise(destinationRepo.list);
  const destinations = (data ?? [])
    .filter((destination) => (isMove ? destination.move : destination.copy))
    .sort((left, right) => Number(right.pinned) - Number(left.pinned));

  async function reload() {
    await revalidate();
  }

  async function handleAction(destination: Destination) {
    try {
      const selectedItems = await getFinderSelection();
      if (selectedItems.length === 0) {
        await showToast({
          style: Toast.Style.Failure,
          title: "No files selected in Finder",
        });
        return;
      }

      const { files: completedFiles, folders: completedDirectories } = await transferSelection(
        selectedItems,
        destination.path,
        {
          mode,
          conflictAction: preferences.fileConflictAction || "prompt",
          beforeTransfer: async () => closeMainWindow(),
          confirmOverwrite: (name) =>
            confirmAlert({
              title: "File Already Exists",
              message: `${name} already exists in destination. Do you want to overwrite it?`,
              primaryAction: { title: "Overwrite", style: Alert.ActionStyle.Destructive },
              dismissAction: { title: "Skip", style: Alert.ActionStyle.Cancel },
            }),
        },
      );

      const counts = [
        completedFiles > 0 ? `${completedFiles} file${completedFiles === 1 ? "" : "s"}` : "",
        completedDirectories > 0 ? `${completedDirectories} folder${completedDirectories === 1 ? "" : "s"}` : "",
      ].filter(Boolean);
      if (counts.length > 0) {
        await showToast({
          style: Toast.Style.Success,
          title: `${isMove ? "Moved" : "Copied"} ${counts.join(" and ")}`,
        });
      }
    } catch (error) {
      await showFailureToast(error, { title: `Failed to ${mode} files` });
    }
  }

  return (
    <List isLoading={isLoading} searchBarPlaceholder="Search Destinations...">
      {destinations.length === 0 ? (
        <List.EmptyView
          title="No Destinations Available"
          icon={Icon.NewFolder}
          actions={
            <ActionPanel>
              <Action.Push
                title="Add New Destination"
                icon={Icon.NewFolder}
                target={<DestinationForm onSaved={reload} />}
              />
            </ActionPanel>
          }
        />
      ) : (
        destinations.map((destination) => (
          <List.Item
            key={destination.id}
            title={destination.name}
            subtitle={preferences.showPath ? destination.path : undefined}
            keywords={destination.keywords}
            accessories={destination.pinned ? [{ icon: Icon.Star }] : []}
            actions={
              <ActionPanel>
                <Action
                  title={isMove ? "Move Here" : "Copy Here"}
                  icon={isMove ? Icon.ArrowRight : Icon.Duplicate}
                  onAction={() => handleAction(destination)}
                />
                <DestinationActions destination={destination} onChanged={reload} />
              </ActionPanel>
            }
          />
        ))
      )}
    </List>
  );
}
