import { defineConfig } from "@tosornmo/qa-kit";

export default defineConfig({
  name: ".NET xUnit example",
  suites: [{ name: ".NET unit tests", type: "dotnet", epic: "Unit tests" }],
  coverage: { dotnet: {} },
  // The Docker sonar-scanner-cli cannot analyse C#; use SonarScanner for .NET (dotnet-sonarscanner) for this stack.
  sonar: false,
});
