import { Action, Alert, Icon, Keyboard, Toast, confirmAlert, showToast } from "@raycast/api";
import { showFailureToast } from "@raycast/utils";
import DestinationForm from "../destination-form";
import type { Destination } from "../domain/destination";
import { destinationRepo } from "../repo/destination";

interface DestinationActionsProps {
  destination: Destination;
  onChanged: () => void | Promise<void>;
}

export default function DestinationActions({ destination, onChanged }: DestinationActionsProps) {
  async function togglePin() {
    const updated = { ...destination, pinned: !destination.pinned };
    try {
      await destinationRepo.applyChanges([{ before: destination, after: updated }]);
      await onChanged();
      await showToast({
        style: Toast.Style.Success,
        title: updated.pinned ? "Destination pinned" : "Destination unpinned",
      });
    } catch (error) {
      await showFailureToast(error, { title: "Failed to update favorite" });
    }
  }

  async function deleteDestination() {
    const confirmed = await confirmAlert({
      title: "Delete Destination",
      message: `Are you sure you want to delete the destination "${destination.name}"?`,
      icon: Icon.Trash,
      primaryAction: { title: "Delete", style: Alert.ActionStyle.Destructive },
      dismissAction: { title: "Cancel", style: Alert.ActionStyle.Cancel },
    });
    if (!confirmed) return;

    try {
      await destinationRepo.applyChanges([{ before: destination }]);
      await onChanged();
    } catch (error) {
      await showFailureToast(error, { title: "Failed to delete destination" });
    }
  }

  return (
    <>
      <Action.Push
        title="Edit"
        icon={Icon.Pencil}
        target={<DestinationForm destination={destination} onSaved={onChanged} />}
      />
      <Action
        title={destination.pinned ? "Remove from Favorites" : "Add to Favorites"}
        icon={destination.pinned ? Icon.StarDisabled : Icon.Star}
        onAction={togglePin}
      />
      <Action
        title="Delete"
        style={Action.Style.Destructive}
        icon={Icon.Trash}
        shortcut={Keyboard.Shortcut.Common.Remove}
        onAction={deleteDestination}
      />
    </>
  );
}
