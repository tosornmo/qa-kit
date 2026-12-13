import { existsSync } from "node:fs";
import { defineConfig } from "@tosornmo/qa-kit";

const mvn = existsSync("mvnw") ? "./mvnw" : "mvn";

export default defineConfig({
  name: "Java Maven example",
  suites: [{ name: "Java unit tests", type: "maven", epic: "Unit tests" }],
  coverage: {
    commands: [{ name: "jacoco", command: mvn, args: ["-B", "verify"], reports: ["target/site/jacoco/jacoco.xml"] }],
  },
  sonar: {
    properties: {
      "sonar.sources": "src/main/java",
      "sonar.tests": "src/test/java",
      "sonar.java.binaries": "target/classes",
      "sonar.coverage.jacoco.xmlReportPaths": "target/site/jacoco/jacoco.xml",
    },
  },
});
