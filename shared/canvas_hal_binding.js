export function resetHalNodeBinding(data) {
  const {
    hal_rule_id,
    hal_revision,
    hal_instance_id,
    hal_saved_text,
    hal_migrated_hea,
    ...rest
  } = data || {};
  return rest;
}
