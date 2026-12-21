// One representation for the directory, the member's profile, and admin review.
export function profileView(row, { privateFields = false } = {}) {
  const p = row.profile || {};
  const mentor = row.role === "mentor";
  return {
    id: row.user_id,
    name: p.name || "Member",
    role: row.role,
    ...(privateFields ? { email: row.email } : {}),
    avatar: p.avatar || "/assets/member-avatar.svg",
    joinedAt: row.created_at?.slice(0, 10),
    stageOrInterest: p.stageOrInterest || "",
    ...(mentor
      ? {
          mentorId: row.user_id,
          status: row.approval_status,
          title: p.headline || "",
          headline: p.headline || "",
          bio: p.bio || "",
          location: p.location || "",
          institution: p.universityOrCompany || "",
          destinationCountries: p.destinationCountries || [],
          educationStage: p.educationStage || [],
          categories: p.categories || [
            "College, Course & University Admissions",
            "Early-Career Guidance",
          ],
          schools: p.schools || [],
          companies: p.companies || [],
          languages: p.languages || ["English"],
          rating: 0,
          reviewCount: 0,
          yearsExperience: 0,
          formats: p.formats?.length
            ? p.formats
            : [
                {
                  id: "default-video",
                  name: "1-on-1 Video Call",
                  duration: "45 mins",
                  price: 50,
                  description: "Guidance consultation",
                },
                {
                  id: "default-audio",
                  name: "Quick Audio Q&A",
                  duration: "20 mins",
                  price: 25,
                  description: "Focused guidance questions",
                },
              ],
          availableSlots: p.availableSlots || [],
          topics: (p.topics || []).map((topic, i) =>
            typeof topic === "string"
              ? { id: `topic-${i}`, title: topic, description: "" }
              : topic,
          ),
          credentials: privateFields
            ? {
                submittedAt: row.created_at?.slice(0, 10),
                verificationNotes: row.review_note || "",
                vettedBy:
                  row.approval_status === "APPROVED"
                    ? "Administrator"
                    : "Pending review",
              }
            : {},
          reviews: [],
        }
      : {}),
  };
}

export function signupProfile(body) {
  const clean = (value, max = 200) =>
    typeof value === "string" ? value.trim().slice(0, max) : "";
  const name = clean(body.name);
  const email = clean(body.email, 254).toLowerCase();
  const role = body.role;
  if (
    !name ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    !["seeker", "mentor"].includes(role)
  ) {
    throw Object.assign(
      new Error("Enter a name, valid email, and member role."),
      { status: 400 },
    );
  }
  if (
    typeof body.password !== "string" ||
    body.password.length < 8 ||
    body.password.length > 128
  ) {
    throw Object.assign(
      new Error("Use a password between 8 and 128 characters."),
      { status: 400 },
    );
  }
  return {
    name,
    email,
    role,
    stageOrInterest: clean(body.stageOrInterest),
    headline: clean(body.headline),
    bio: clean(body.bio, 4000),
    universityOrCompany: clean(body.universityOrCompany),
    location: clean(body.location),
    topics: Array.isArray(body.topics)
      ? body.topics
          .slice(0, 20)
          .map((t) => clean(t))
          .filter(Boolean)
      : [],
  };
}

export function profilePatch(input) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw Object.assign(new Error("Invalid profile."), { status: 400 });
  const result = {};
  const strings = ["headline", "bio", "location"];
  const arrays = {
    topics: ["id", "title", "description"],
    languages: null,
    destinationCountries: null,
    educationStage: null,
    categories: null,
    schools: ["name", "degree", "year"],
    companies: ["name", "role", "period"],
    formats: ["id", "name", "duration", "price", "description"],
    availableSlots: ["id", "date", "time", "isBooked"],
  };
  const invalid = () => {
    throw Object.assign(new Error("Invalid profile field."), { status: 400 });
  };
  for (const key of strings)
    if (key in input) {
      if (
        typeof input[key] !== "string" ||
        input[key].length > (key === "bio" ? 4000 : 200)
      )
        invalid();
      result[key] = input[key].trim();
    }
  for (const [key, fields] of Object.entries(arrays))
    if (key in input) {
      if (!Array.isArray(input[key]) || input[key].length > 50) invalid();
      result[key] = input[key].map((value) => {
        if (typeof value === "string" && (!fields || key === "topics"))
          return value.slice(0, 200);
        if (
          !fields ||
          !value ||
          typeof value !== "object" ||
          Array.isArray(value)
        )
          invalid();
        return Object.fromEntries(
          fields
            .filter((field) => field in value)
            .map((field) => {
              const item = value[field];
              if (field === "price") {
                if (
                  typeof item !== "number" ||
                  !Number.isFinite(item) ||
                  item < 0
                )
                  invalid();
              } else if (field === "isBooked") {
                if (typeof item !== "boolean") invalid();
              } else if (typeof item !== "string" || item.length > 1000)
                invalid();
              return [field, item];
            }),
        );
      });
    }
  return result;
}
