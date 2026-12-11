import {
  serializeBindingContext,
  validateKasumiBindingEnvelope,
} from "../shared/template_binding_contract.js";

const KASUMI_TYPES = new Set(["kasumi.wordo", "kasumi.nexcel"]);

function bindingField(content) {
  if (typeof content !== "string") return { present: false, value: undefined };
  try {
    const envelope = JSON.parse(content);
    if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) {
      return { present: false, value: undefined };
    }
    return Object.hasOwn(envelope, "template_bindings")
      ? { present: true, value: envelope.template_bindings }
      : { present: false, value: undefined };
  } catch {
    return { present: false, value: undefined };
  }
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export class TemplateBindingValidationError extends Error {
  constructor(code, message, status, report) {
    super(message);
    this.name = "TemplateBindingValidationError";
    this.code = code;
    this.status = status;
    this.report = report;
  }
}

export function inspectTemplateBindingPayload(
  payload,
  artefactType,
  options = {},
) {
  if (!KASUMI_TYPES.has(artefactType)) {
    return {
      present: false,
      valid: true,
      writable: true,
      diagnostics: [],
      truncated: false,
    };
  }
  return validateKasumiBindingEnvelope(payload?.content, artefactType, options);
}

export function assertTemplateBindingCreate(payload, artefactType) {
  const report = inspectTemplateBindingPayload(payload, artefactType);
  const unsupportedVersion = report.diagnostics.some(
    (diagnostic) => diagnostic.code === "binding.contract_version_unsupported",
  );
  const blockingDiagnostics = report.diagnostics.filter(
    (diagnostic) =>
      diagnostic.severity === "error" &&
      diagnostic.code !== "binding.contract_version_unsupported",
  );
  if (
    blockingDiagnostics.length > 0 ||
    (report.present && !report.writable && !unsupportedVersion)
  ) {
    throw new TemplateBindingValidationError(
      report.diagnostics.some(
        (diagnostic) => diagnostic.code === "binding.limit_exceeded",
      )
        ? "template_binding_limit_exceeded"
        : "template_binding_invalid",
      "Kasumi template binding contract is invalid for creation.",
      report.diagnostics.some(
        (diagnostic) => diagnostic.code === "binding.limit_exceeded",
      )
        ? 413
        : 422,
      report,
    );
  }
  return report;
}

export function assertTemplateBindingUpdate(
  currentPayload,
  nextPayload,
  artefactType,
) {
  const report = inspectTemplateBindingPayload(nextPayload, artefactType);
  const blockingDiagnostics = report.diagnostics.filter(
    (diagnostic) =>
      diagnostic.severity === "error" &&
      diagnostic.code !== "binding.contract_version_unsupported",
  );
  if (blockingDiagnostics.length > 0) {
    throw new TemplateBindingValidationError(
      report.diagnostics.some(
        (diagnostic) => diagnostic.code === "binding.limit_exceeded",
      )
        ? "template_binding_limit_exceeded"
        : "template_binding_invalid",
      "Kasumi template binding contract is invalid.",
      report.diagnostics.some(
        (diagnostic) => diagnostic.code === "binding.limit_exceeded",
      )
        ? 413
        : 422,
      report,
    );
  }
  if (report.present && !report.writable) {
    const current = bindingField(currentPayload?.content);
    const next = bindingField(nextPayload?.content);
    const preserved =
      current.present &&
      next.present &&
      stableJson(current.value) === stableJson(next.value);
    const unknownMajor = report.diagnostics.some(
      (diagnostic) =>
        diagnostic.code === "binding.contract_version_unsupported" &&
        diagnostic.severity === "error",
    );
    const opaquePayloadPreserved =
      currentPayload?.content === nextPayload?.content;
    if (!preserved || (unknownMajor && !opaquePayloadPreserved)) {
      throw new TemplateBindingValidationError(
        "template_binding_read_only",
        unknownMajor
          ? "Artefacts with an unsupported template binding major must remain byte-identical."
          : "Unsupported template binding versions must be preserved without mutation.",
        409,
        report,
      );
    }
  }
  return report;
}

export function bindingContextForPayload(payload, artefactType) {
  const report = inspectTemplateBindingPayload(payload, artefactType);
  if (!report.present || !report.envelope) return { report, bindings: [] };
  return {
    report,
    bindings: serializeBindingContext(
      report.envelope.template_bindings,
      report,
    ),
  };
}
