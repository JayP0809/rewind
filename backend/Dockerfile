# syntax=docker/dockerfile:1
# Rewind backend image: build with the JDK, run on a JRE as a non-root user.

# ---- build: compile, test-free package, split into cacheable layers
FROM eclipse-temurin:21-jdk AS build
# The Maven Wrapper needs unzip: without it, it downloads the .tar.gz distribution instead, which
# cannot match the SHA-256 pinned for the .zip. Build stage only; the runtime image is unaffected.
RUN apt-get update && apt-get install -y --no-install-recommends unzip && rm -rf /var/lib/apt/lists/*
WORKDIR /workspace
COPY .mvn .mvn
COPY mvnw pom.xml ./
RUN --mount=type=cache,target=/root/.m2 ./mvnw -B -ntp dependency:go-offline
COPY src src
# Tests run in CI (./mvnw verify), where Docker is available for Testcontainers.
RUN --mount=type=cache,target=/root/.m2 ./mvnw -B -ntp -DskipTests package \
 && java -Djarmode=tools -jar target/rewind-backend.jar extract --layers --destination target/extracted

# ---- runtime: JRE only, no build tools, non-root
FROM eclipse-temurin:21-jre
RUN groupadd --system rewind && useradd --system --gid rewind --no-create-home --shell /usr/sbin/nologin rewind
WORKDIR /app
# Least-changing layers first so a code change rebuilds only the last layer.
COPY --from=build --chown=rewind:rewind /workspace/target/extracted/dependencies/ ./
COPY --from=build --chown=rewind:rewind /workspace/target/extracted/spring-boot-loader/ ./
COPY --from=build --chown=rewind:rewind /workspace/target/extracted/snapshot-dependencies/ ./
COPY --from=build --chown=rewind:rewind /workspace/target/extracted/application/ ./
# Class data sharing: a training start records the classes the application loads, so a
# real start reads them ready made. Measured about 26 percent faster to ready at 0.1 CPU and 30
# percent at 1 CPU. The training start reaches no database and no network; its
# sign-in values are placeholders that exist only inside this step.
RUN REWIND_AUTH_ENABLED=true REWIND_AUTH_ISSUER=https://training.invalid REWIND_AUTH_AUDIENCE=https://training.invalid/api REWIND_AUTH_AUTHORIZED_PARTIES=training-client \
    java -XX:TieredStopAtLevel=1 -XX:ArchiveClassesAtExit=/app/app.jsa -Dspring.context.exit=onRefresh \
      -Dspring.flyway.enabled=false -Dspring.datasource.url=jdbc:postgresql://127.0.0.1:1/training \
      -Dspring.datasource.hikari.initialization-fail-timeout=-1 -jar rewind-backend.jar >/tmp/training.log 2>&1 \
    && test -s /app/app.jsa || { tail -40 /tmp/training.log; exit 1; }; rm -f /tmp/training.log
USER rewind
EXPOSE 8080
# Sized for small containers (for example 512 MB): heap follows the container limit.
ENV JAVA_TOOL_OPTIONS="-XX:MaxRAMPercentage=70 -XX:+ExitOnOutOfMemoryError -XX:TieredStopAtLevel=1"
ENTRYPOINT ["java", "-XX:SharedArchiveFile=/app/app.jsa", "-jar", "rewind-backend.jar"]
