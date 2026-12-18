export type QueryArgs = { query?: string; profileType?: string; entityType?: string; slug?: string };

export function fixtureDirectory(sourceMode: string | undefined, listeners: Set<() => void>) {
  const empty: unknown[] = [];
  const communities = [
    { slug: "afterglow", title: "Afterglow", imageUrl: "/test-media/event-poster.png" },
    {
      slug: "playwright-afterglow-social",
      title: "Afterglow Social",
      imageUrl: "/test-media/event-poster.png",
    },
  ];
  const publicCommunities = [
    ...communities,
    { slug: "night-market", title: "Night Market", imageUrl: "/test-media/event-poster.png" },
  ];
  const scrollCommunities = Array.from({ length: 8 }, (_, index) => ({
    slug: `scroll-community-${index + 1}`,
    title: `Scroll Community ${index + 1}`,
  }));
  let searchLoading = sourceMode === "search-loading";
  if (searchLoading && typeof window !== "undefined")
    window.addEventListener(
      "release-community-search",
      () => {
        searchLoading = false;
        listeners.forEach((listener) => listener());
      },
      { once: true },
    );
  const people = [{ slug: "aurora", title: "Aurora", imageUrl: "/test-media/event-poster.png" }];

  function lookupPeople(args: QueryArgs) {
    return people
      .filter((person) => person.title.toLowerCase().includes(args.query?.toLowerCase() ?? ""))
      .map((person) => ({
        slug: person.slug,
        displayName: person.title,
        avatarImageUrl: person.imageUrl,
        profilePath: `/${person.slug}`,
        roleTags: [],
        tags: [],
      }));
  }

  function publicProfile(args: QueryArgs) {
    if (args.profileType === "person") {
      const person = people.find((item) => item.slug === args.slug);
      return person
        ? {
            slug: person.slug,
            displayName: person.title,
            avatarImageUrl: person.imageUrl,
            profileType: "person",
            person: { roleTags: [] },
            tags: [],
            mediaKit: {},
          }
        : null;
    }
    const community = publicCommunities.find((item) => item.slug === args.slug);
    return community
      ? {
          slug: community.slug,
          displayName: community.title,
          avatarImageUrl: community.imageUrl,
          mediaKit: { primaryLogo: { imageUrl: community.imageUrl } },
        }
      : null;
  }

  function search(args: QueryArgs) {
    if (args.entityType === "world")
      return [
        {
          entityType: "world",
          slug: "harbor-world",
          title: "Harbor World",
          routePath: "/harbor-world",
          imageUrl: "/test-media/event-poster.png",
        },
      ];
    const query = args.query?.toLowerCase() ?? "";
    return (query.startsWith("scroll") ? scrollCommunities : publicCommunities)
      .filter((item) => `${item.title} ${item.slug}`.toLowerCase().includes(query))
      .map((item) => ({
        ...item,
        entityType: "profile",
        profileType: "community",
        routePath: `/${item.slug}`,
        logoImageUrl: "imageUrl" in item ? item.imageUrl : undefined,
      }));
  }

  function searchLocal(args?: QueryArgs) {
    if (args?.profileType === "community") {
      if (searchLoading) return undefined;
      const query = args.query?.toLowerCase() ?? "";
      const results = query.startsWith("scroll") ? scrollCommunities : communities;
      return results.filter((community) =>
        `${community.title} ${community.slug}`.toLowerCase().includes(query),
      );
    }
    return args?.profileType === "person" && args.query?.toLowerCase().includes("aurora") ? people : empty;
  }

  function managedCommunities() {
    return communities.map((community, index) => ({
      profileId: `community-${index}`,
      slug: community.slug,
      displayName: community.title,
      imageUrl: community.imageUrl,
      roleLabel: index === 0 ? "Owner" : "Staff",
    }));
  }

  return {
    empty,
    lookupPeople,
    publicProfile,
    managedCommunities,
    search,
    searchLocal,
    get loading() {
      return searchLoading;
    },
  };
}
