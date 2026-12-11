export async function main(): Promise<void> {
  // Bootstrap placeholder; full CLI transport wiring lands in server-cli.
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
