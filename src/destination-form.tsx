import {
  Action,
  ActionPanel,
  Form,
  Toast,
  getPreferenceValues,
  popToRoot,
  showToast,
  useNavigation,
} from "@raycast/api";
import { FormValidation, showFailureToast, useForm } from "@raycast/utils";
import { randomUUID } from "node:crypto";
import type { Destination } from "./domain/destination";
import { destinationRepo } from "./repo/destination";
import { checkDirExists } from "./utils/filesystem";

interface DestinationFormProps {
  destination?: Destination;
  onSaved?: () => void | Promise<void>;
}

interface DestinationFormValues {
  name: string;
  directory: string[];
  enableCopy: boolean;
  enableMove: boolean;
}

export default function DestinationForm({ destination, onSaved }: DestinationFormProps) {
  const { showHiddenFolders } = getPreferenceValues<Preferences>();
  const { pop } = useNavigation();
  const { handleSubmit, itemProps } = useForm<DestinationFormValues>({
    async onSubmit(values) {
      const [path] = values.directory;
      if (!(await checkDirExists(path))) {
        await showToast({ style: Toast.Style.Failure, title: "Directory does not exist" });
        return;
      }

      const updated: Destination = {
        id: destination?.id ?? randomUUID(),
        name: values.name,
        path,
        keywords: destination?.keywords ?? [],
        copy: values.enableCopy,
        move: values.enableMove,
        pinned: destination?.pinned ?? false,
      };
      try {
        await destinationRepo.applyChanges([{ before: destination, after: updated }]);
      } catch (error) {
        await showFailureToast(error, { title: "Failed to save destination" });
        return;
      }

      await showToast({
        style: Toast.Style.Success,
        title: destination ? "Destination updated" : "Destination added",
      });

      if (onSaved) {
        await onSaved();
        pop();
      } else {
        await popToRoot();
      }
    },
    initialValues: {
      name: destination?.name,
      directory: destination ? [destination.path] : [],
      enableCopy: destination?.copy ?? true,
      enableMove: destination?.move ?? true,
    },
    validation: {
      name: (value) => (value?.trim() ? undefined : "Name is required"),
      directory: FormValidation.Required,
    },
  });

  return (
    <Form
      actions={
        <ActionPanel>
          <Action.SubmitForm title="Save Destination" onSubmit={handleSubmit} />
        </ActionPanel>
      }
    >
      <Form.TextField title="Name" placeholder="Enter destination name" {...itemProps.name} />
      <Form.FilePicker
        title="Destination Directory"
        allowMultipleSelection={false}
        canChooseDirectories={true}
        canChooseFiles={false}
        showHiddenFiles={showHiddenFolders}
        {...itemProps.directory}
      />
      <Form.Checkbox label="Enable Copy" {...itemProps.enableCopy} />
      <Form.Checkbox label="Enable Move" {...itemProps.enableMove} />
    </Form>
  );
}
