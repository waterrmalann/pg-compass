import {
  MAX_QUERY_TIMEOUT_SECONDS,
  type AppSettingsPatch,
} from "../../shared/types/settings";
import {
  MAX_PATH_LENGTH,
  asInteger,
  asOptionalBoolean,
  asOptionalString,
  asRecord,
  assertAllowedKeys,
  assertSerializedSize,
} from "./primitives";

export function validateSettingsPatch(value: unknown): AppSettingsPatch {
  assertSerializedSize(value, "settingsPatch", 100_000);
  const patch = asRecord(value, "settingsPatch");
  assertAllowedKeys(patch, "settingsPatch", [
    "general",
    "appearance",
    "privacy",
  ]);

  if (patch.general !== undefined) {
    const general = asRecord(patch.general, "settingsPatch.general");
    assertAllowedKeys(general, "settingsPatch.general", [
      "readOnlyMode",
      "shellAccess",
      "psqlPath",
      "enableDevTools",
      "hideInternalSchemas",
      "queryTimeoutSeconds",
    ]);
    asOptionalBoolean(
      general.readOnlyMode,
      "settingsPatch.general.readOnlyMode",
    );
    asOptionalBoolean(general.shellAccess, "settingsPatch.general.shellAccess");
    asOptionalString(general.psqlPath, "settingsPatch.general.psqlPath", {
      maxLength: MAX_PATH_LENGTH,
      allowEmpty: true,
    });
    asOptionalBoolean(
      general.enableDevTools,
      "settingsPatch.general.enableDevTools",
    );
    asOptionalBoolean(
      general.hideInternalSchemas,
      "settingsPatch.general.hideInternalSchemas",
    );
    if (general.queryTimeoutSeconds !== undefined) {
      asInteger(
        general.queryTimeoutSeconds,
        "settingsPatch.general.queryTimeoutSeconds",
        0,
        MAX_QUERY_TIMEOUT_SECONDS,
      );
    }
  }

  if (patch.appearance !== undefined) {
    const appearance = asRecord(patch.appearance, "settingsPatch.appearance");
    assertAllowedKeys(appearance, "settingsPatch.appearance", [
      "theme",
      "sidebarWidth",
      "density",
    ]);
    if (
      appearance.theme !== undefined &&
      appearance.theme !== "light" &&
      appearance.theme !== "dark" &&
      appearance.theme !== "system"
    ) {
      throw new TypeError("settingsPatch.appearance.theme is invalid.");
    }
    if (
      appearance.density !== undefined &&
      appearance.density !== "compact" &&
      appearance.density !== "comfortable"
    ) {
      throw new TypeError("settingsPatch.appearance.density is invalid.");
    }
    if (appearance.sidebarWidth !== undefined) {
      asInteger(
        appearance.sidebarWidth,
        "settingsPatch.appearance.sidebarWidth",
        240,
        4_096,
      );
    }
  }

  if (patch.privacy !== undefined) {
    const privacy = asRecord(patch.privacy, "settingsPatch.privacy");
    assertAllowedKeys(privacy, "settingsPatch.privacy", ["automaticUpdates"]);
    asOptionalBoolean(
      privacy.automaticUpdates,
      "settingsPatch.privacy.automaticUpdates",
    );
  }

  return value as AppSettingsPatch;
}
