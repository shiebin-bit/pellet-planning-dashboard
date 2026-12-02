// Explicitly select the dates formerly covered by the draft cutoff fixture.
exports.selectIssueDatesThrough = async (dialog, through) => {
  await dialog.getByRole('button', { name: 'Refresh eligible orders', exact: true }).waitFor();
  const dates = dialog.locator('input[aria-label^="Issue date "]');
  for (const checkbox of await dates.all()) {
    const date = (await checkbox.getAttribute('aria-label')).slice('Issue date '.length);
    await checkbox.setChecked(date <= through);
  }
};
