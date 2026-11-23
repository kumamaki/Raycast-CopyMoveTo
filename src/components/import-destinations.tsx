import {
  Action,
  ActionPanel,
  Alert,
  Color,
  Form,
  Icon,
  List,
  Toast,
  confirmAlert,
  showToast,
  useNavigation,
} from "@raycast/api";
import { showFailureToast } from "@raycast/utils";
import { useRef, useState } from "react";

import type { Destination } from "../domain/destination";
import {
  type ImportConflictStrategy,
  type ImportPreview,
  type ImportStatus,
  buildImportPreview,
  mergeImportedDestinations,
} from "../domain/import";
import { destinationRepo } from "../repo/destination";
import { createDirectoryPathKey } from "../services/directory-path";
import { readDestinationImport, verifyImportFolders } from "../services/destination-import";
import { checkDirExists } from "../utils/filesystem";

interface Props {
  onImported: () => void | Promise<void>;
}

interface Review {
  preview: ImportPreview;
  existing: Destination[];
}

export function ImportDestinationsForm({ onImported }: Props) {
  const { pop } = useNavigation();
  const [files, setFiles] = useState<string[]>([]);
  const [fileError, setFileError] = useState<string>();
  const [review, setReview] = useState<Review>();
  const [isApplying, setIsApplying] = useState(false);
  const operationInProgress = useRef(false);

  async function previewImport() {
    if (operationInProgress.current) return;
    const filePath = files[0];
    if (!filePath) {
      setFileError("Choose a CSV or JSON file.");
      return;
    }

    operationInProgress.current = true;
    try {
      const [parsed, existing] = await Promise.all([readDestinationImport(filePath), destinationRepo.list()]);
      const preview = await buildImportPreview(parsed, existing, checkDirExists, undefined, createDirectoryPathKey());
      setFileError(undefined);
      setReview({ preview, existing });
    } catch (error) {
      setFileError(error instanceof Error ? error.message : String(error));
    } finally {
      operationInProgress.current = false;
    }
  }

  if (!review) {
    return (
      <Form
        navigationTitle="Import Destinations"
        actions={
          <ActionPanel>
            <Action.SubmitForm title="Preview Import" icon={Icon.Eye} onSubmit={previewImport} />
          </ActionPanel>
        }
      >
        <Form.FilePicker
          id="import-file"
          title="CSV or JSON File"
          allowMultipleSelection={false}
          canChooseDirectories={false}
          canChooseFiles
          value={files}
          error={fileError}
          onChange={(value) => {
            setFiles(value);
            setFileError(undefined);
          }}
        />
      </Form>
    );
  }

  const { existing, preview } = review;
  const canAdd = preview.items.some((item) => item.status === "valid");
  const canReplace = preview.items.some((item) => item.replacement);

  async function apply(strategy: ImportConflictStrategy) {
    if (operationInProgress.current) return;
    operationInProgress.current = true;
    setIsApplying(true);
    try {
      const result = mergeImportedDestinations(existing, preview, strategy, createDirectoryPathKey());
      if (result.changes.length === 0) {
        await showToast({ style: Toast.Style.Failure, title: "No destinations to import" });
        return;
      }

      const summary = `${result.importedCount} added, ${result.replacedCount} replaced, ${result.skippedCount} skipped`;
      const confirmed = await confirmAlert({
        title: result.replacedCount > 0 ? "Import and Replace Destinations?" : "Import Destinations?",
        message: summary,
        primaryAction: {
          title: result.replacedCount > 0 ? "Import and Replace" : "Import",
          style: result.replacedCount > 0 ? Alert.ActionStyle.Destructive : Alert.ActionStyle.Default,
        },
      });
      if (!confirmed) return;

      await verifyImportFolders(result.changes);
      await destinationRepo.applyChanges(result.changes, existing);
      await onImported();
      pop();
      await showToast({ style: Toast.Style.Success, title: "Import Complete", message: summary });
    } catch (error) {
      await showFailureToast(error, { title: "Import failed" });
    } finally {
      operationInProgress.current = false;
      setIsApplying(false);
    }
  }

  const actions = (
    <ActionPanel>
      {preview.fatalErrors.length === 0 && canAdd && (
        <Action title="Import and Skip Duplicates" icon={Icon.Download} onAction={() => apply("skip")} />
      )}
      <Action
        title="Back to File Selection"
        icon={Icon.ArrowLeft}
        onAction={() => {
          if (!operationInProgress.current) setReview(undefined);
        }}
      />
      {preview.fatalErrors.length === 0 && canReplace && (
        <Action
          title="Import and Replace Matches"
          icon={Icon.Download}
          style={Action.Style.Destructive}
          onAction={() => apply("replace")}
        />
      )}
    </ActionPanel>
  );
  const sections: { status: ImportStatus; title: string }[] = [
    { status: "valid", title: "Ready to Import" },
    { status: "duplicate", title: "Duplicates" },
    { status: "missing-folder", title: "Missing Folders" },
    { status: "invalid", title: "Invalid Entries" },
  ];

  return (
    <List
      navigationTitle="Import Preview"
      searchBarPlaceholder="Filter preview entries"
      actions={actions}
      isLoading={isApplying}
    >
      {preview.fatalErrors.map((error, index) => (
        <List.Item
          key={`error-${index}`}
          title="Import File Error"
          subtitle={error}
          icon={Icon.ExclamationMark}
          actions={actions}
        />
      ))}
      {preview.fatalErrors.length === 0 && preview.items.length === 0 && (
        <List.EmptyView title="No Destinations in File" actions={actions} />
      )}
      {sections.map(({ status, title }) => {
        const items = preview.items.filter((item) => item.status === status);
        if (items.length === 0) return null;

        return (
          <List.Section key={status} title={`${title} (${items.length})`}>
            {items.map((item) => {
              const reason = item.messages.join(" ");
              const icon =
                item.status === "valid"
                  ? { source: Icon.CheckCircle, tintColor: Color.Green }
                  : item.status === "duplicate"
                    ? { source: Icon.Duplicate, tintColor: Color.Yellow }
                    : { source: Icon.ExclamationMark, tintColor: Color.Red };
              return (
                <List.Item
                  key={item.sourceIndex}
                  title={item.destination?.name ?? item.sourceLabel}
                  subtitle={reason || item.destination?.path}
                  accessories={[
                    { text: item.sourceLabel, tooltip: item.destination?.path },
                    ...(item.replacement
                      ? [{ text: "Replaceable", tooltip: `${item.replacement.name} · ${item.replacement.path}` }]
                      : []),
                  ]}
                  keywords={[item.sourceLabel, item.destination?.path ?? "", ...item.messages]}
                  icon={icon}
                  actions={actions}
                />
              );
            })}
          </List.Section>
        );
      })}
    </List>
  );
}
