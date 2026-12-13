# Changesets

Every pull request that changes published behaviour adds a changeset: run `npx changeset`, pick patch/minor/major
and describe the change for consumers. The release workflow turns pending changesets into a version PR, and
merging that PR publishes to GitHub Packages.
