import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { signInWithEmailAndPassword } from "firebase/auth";
import { auth } from "../../services/firebase";
import { api } from "../../services/api";
import { useAuth } from "../../context/AuthContext";
import { COURSES, YEARS } from "../../constants/courses";
import { MdSchool, MdPerson, MdVisibility, MdVisibilityOff, MdEmail, MdLock, MdBadge, MdBook, MdCalendarToday, MdAssignment, MdArrowForward, MdClose, MdCheckCircle, MdErrorOutline } from "react-icons/md";
import toast from "react-hot-toast";

export default function SignUpForm({ onSwitchToSignIn }) {
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();
  const { role, loading: authLoading } = useAuth();
  const [registered, setRegistered] = useState(false);
  // Shown only for the "email already exists" case, because that one needs a
  // button ("Sign in instead") — a toast cannot carry an action the student
  // can reliably tap on a phone.
  const [existingEmailError, setExistingEmailError] = useState("");

  useEffect(() => {
    if (!registered || authLoading || !role) return;
    navigate("/dashboard");
  }, [registered, authLoading, role, navigate]);

  const [form, setForm] = useState({
    firstName: "",
    lastName: "",
    email: "",
    password: "",
    confirmPassword: "",
    schoolId: "",
    course: "",
    year: "",
    section: "",
  });

  const update = (field, value) => setForm((prev) => ({ ...prev, [field]: value }));

  const passwordRequirements = {
    minLength: form.password.length >= 8,
    hasUppercase: /[A-Z]/.test(form.password),
    hasLowercase: /[a-z]/.test(form.password),
    hasNumber: /[0-9]/.test(form.password),
  };

  /** Maps any register-phase failure to the message the student should see. */
  const registrationErrorMessage = (err) => {
    const msg = err?.message || "";
    const code = err?.code || "";
    const status = err?.status;

    if (status === 429 || msg.includes("Too many authentication") || msg.includes("Too many registration")) {
      return "Too many attempts from this network. Please wait a few minutes and try again.";
    }
    if (status === 409 || msg.includes("already registered") || msg.includes("email-already-in-use") || code === "auth/email-already-in-use") {
      return "This email is already registered";
    }
    if (status === 400 && msg.includes("Validation failed")) {
      // "Validation failed: course: Course is required; …" → show the field list.
      return msg.replace(/^Validation failed:?\s*/, "");
    }
    if (msg.includes("Required fields")) {
      return "Please fill in all required fields";
    }
    if (code === "auth/invalid-email" || msg.includes("Invalid email")) {
      return "Invalid email address";
    }
    if (code === "auth/weak-password" || msg.includes("Password")) {
      return msg.replace(/^Firebase: Error \([^)]*\)\.?\s*/, "");
    }
    if (msg.includes("Request timed out")) {
      return msg;
    }
    if (msg.includes("Server is offline") || msg.includes("Network error")) {
      return msg;
    }
    if (status >= 500 || msg.includes("Registration failed")) {
      return "The server had a problem. Please try again in a moment.";
    }
    return "Registration failed. Please try again.";
  };

  const isAlreadyRegistered = (err) => {
    const msg = err?.message || "";
    return err?.status === 409
      || msg.includes("already registered")
      || msg.includes("email-already-in-use")
      || err?.code === "auth/email-already-in-use";
  };

  const handleSubmit = async (e) => {
    e.preventDefault();

    if (form.password !== form.confirmPassword) {
      return toast.error("Passwords do not match");
    }
    if (form.password.length < 8) {
      return toast.error("Password must be at least 8 characters");
    }
    if (!form.firstName || !form.lastName || !form.email) {
      return toast.error("Please fill in all required fields");
    }
    if (!form.schoolId) {
      return toast.error("School ID is required");
    }
    // Matches registerSchema (min(1) on course/year/section) so an incomplete
    // form never reaches the API and never burns a rate-limit slot.
    if (!form.course) {
      return toast.error("Please select a course");
    }
    if (!form.year) {
      return toast.error("Please select a year level");
    }
    if (!form.section.trim()) {
      return toast.error("Section is required");
    }

    setExistingEmailError("");
    setLoading(true);

    // Phase 1 — create the account on the backend. Once this resolves the
    // account exists; a later failure must never be reported as registration
    // failing (that is exactly how the "Registration failed" false alarm
    // happened for students whose accounts had already been created).
    try {
      await api.register({
        role: "student",
        email: form.email.trim(),
        password: form.password,
        firstName: form.firstName.trim(),
        lastName: form.lastName.trim(),
        schoolId: form.schoolId.trim(),
        course: form.course,
        year: form.year,
        section: form.section.trim(),
      });
    } catch (err) {
      if (isAlreadyRegistered(err)) {
        setExistingEmailError("This email is already registered");
        setLoading(false);
        return;
      }
      toast.error(registrationErrorMessage(err));
      setLoading(false);
      return;
    }

    // Phase 2 — automatic sign-in. The account is already created at this
    // point; if sign-in fails the student still has a working account and
    // only needs to be pointed at Sign In with their email ready.
    try {
      await signInWithEmailAndPassword(auth, form.email.trim(), form.password);
      toast.success("Registration successful! Welcome to LabTrack!");
      setRegistered(true);
    } catch {
      toast.success("Account created! Please sign in.");
      onSwitchToSignIn?.(form.email.trim());
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <div className="auth-card-head">
        <div className="auth-badge">
          <MdSchool size={14} />
          <span>Student Registration</span>
        </div>
        <h2 className="auth-card-title">Create your account</h2>
      </div>

      {existingEmailError && (
        <div className="auth-error" role="alert" aria-live="assertive">
          <MdErrorOutline size={18} />
          <span>{existingEmailError}</span>
          <button
            type="button"
            className="auth-link auth-error-action"
            onClick={() => onSwitchToSignIn?.(form.email.trim())}
          >
            Sign in instead
          </button>
          <button
            type="button"
            className="auth-error-close"
            onClick={() => setExistingEmailError("")}
            aria-label="Dismiss error"
          >
            &times;
          </button>
        </div>
      )}

      <form className="auth-form" onSubmit={handleSubmit}>
        <div className="auth-section">
          <div className="auth-section-header">
            <span className="auth-section-label">Personal Info</span>
          </div>
          <div className="auth-row">
            <div className="auth-field">
              <label className="auth-label">First Name <span className="auth-required" /></label>
              <div className="auth-input-wrap has-left">
                <input
                  className="auth-input"
                  type="text"
                  placeholder="Juan"
                  value={form.firstName}
                  onChange={(e) => update("firstName", e.target.value)}
                  required
                />
                <span className="auth-input-icon"><MdPerson size={17} /></span>
              </div>
            </div>
            <div className="auth-field">
              <label className="auth-label">Last Name <span className="auth-required" /></label>
              <div className="auth-input-wrap has-left">
                <input
                  className="auth-input"
                  type="text"
                  placeholder="Dela Cruz"
                  value={form.lastName}
                  onChange={(e) => update("lastName", e.target.value)}
                  required
                />
                <span className="auth-input-icon"><MdPerson size={17} /></span>
              </div>
            </div>
          </div>
        </div>

        <div className="auth-section">
          <div className="auth-section-header">
            <span className="auth-section-label">Academic Details</span>
          </div>
          <div className="auth-field">
            <label className="auth-label">School ID <span className="auth-required" /></label>
            <div className="auth-input-wrap has-left">
              <input
                className="auth-input"
                type="text"
                placeholder="e.g. 24D-00001"
                value={form.schoolId}
                onChange={(e) => update("schoolId", e.target.value)}
                required
              />
              <span className="auth-input-icon"><MdBadge size={17} /></span>
            </div>
          </div>
          <div className="auth-row auth-row-3">
            <div className="auth-field">
              <label className="auth-label">Course <span className="auth-required" /></label>
              <div className="auth-input-wrap has-left">
                <select
                  className="auth-input"
                  value={form.course}
                  onChange={(e) => update("course", e.target.value)}
                  required
                >
                  <option value="">Course</option>
                  {COURSES.map((c) => <option key={c}>{c}</option>)}
                </select>
                <span className="auth-input-icon"><MdBook size={17} /></span>
              </div>
            </div>
            <div className="auth-field">
              <label className="auth-label">Year Level <span className="auth-required" /></label>
              <div className="auth-input-wrap has-left">
                <select
                  className="auth-input"
                  value={form.year}
                  onChange={(e) => update("year", e.target.value)}
                  required
                >
                  <option value="">Year</option>
                  {YEARS.map((y) => <option key={y}>{y}</option>)}
                </select>
                <span className="auth-input-icon"><MdCalendarToday size={17} /></span>
              </div>
            </div>
            <div className="auth-field">
              <label className="auth-label">Section <span className="auth-required" /></label>
              <div className="auth-input-wrap has-left">
                <input
                  className="auth-input"
                  type="text"
                  placeholder="e.g. A, 3B"
                  value={form.section}
                  onChange={(e) => update("section", e.target.value)}
                  required
                />
                <span className="auth-input-icon"><MdAssignment size={17} /></span>
              </div>
            </div>
          </div>
        </div>

        <div className="auth-section">
          <div className="auth-section-header">
            <span className="auth-section-label">Account Security</span>
          </div>
          <div className="auth-field">
            <label className="auth-label">Email <span className="auth-required" /></label>
            <div className="auth-input-wrap has-left">
              <input
                className="auth-input"
                type="email"
                placeholder="your.email@slsu.edu.ph"
                value={form.email}
                onChange={(e) => update("email", e.target.value)}
                required
              />
              <span className="auth-input-icon"><MdEmail size={17} /></span>
            </div>
          </div>
          <div className="auth-row">
            <div className="auth-field">
              <label className="auth-label">Password <span className="auth-required" /></label>
              <div className="auth-input-wrap has-left has-toggle">
                <input
                  className="auth-input"
                  type={showPassword ? "text" : "password"}
                  placeholder="Min. 8 characters"
                  value={form.password}
                  onChange={(e) => update("password", e.target.value)}
                  required
                />
                <span className="auth-input-icon"><MdLock size={17} /></span>
                <button type="button" className="auth-password-toggle" onClick={() => setShowPassword(!showPassword)} tabIndex={-1}>
                  {showPassword ? <MdVisibilityOff size={18} /> : <MdVisibility size={18} />}
                </button>
              </div>
              {form.password.length > 0 && (
                <div className="auth-reqs">
                  <div className={`auth-req ${passwordRequirements.minLength ? "met" : "unmet"}`}>
                    {passwordRequirements.minLength ? <MdCheckCircle size={14} /> : <MdClose size={14} />}
                    <span>Minimum 8 characters</span>
                  </div>
                  <div className={`auth-req ${passwordRequirements.hasUppercase ? "met" : "unmet"}`}>
                    {passwordRequirements.hasUppercase ? <MdCheckCircle size={14} /> : <MdClose size={14} />}
                    <span>At least one uppercase letter</span>
                  </div>
                  <div className={`auth-req ${passwordRequirements.hasLowercase ? "met" : "unmet"}`}>
                    {passwordRequirements.hasLowercase ? <MdCheckCircle size={14} /> : <MdClose size={14} />}
                    <span>At least one lowercase letter</span>
                  </div>
                  <div className={`auth-req ${passwordRequirements.hasNumber ? "met" : "unmet"}`}>
                    {passwordRequirements.hasNumber ? <MdCheckCircle size={14} /> : <MdClose size={14} />}
                    <span>At least one number</span>
                  </div>
                </div>
              )}
            </div>
            <div className="auth-field">
              <label className="auth-label">Confirm Password <span className="auth-required" /></label>
              <div className="auth-input-wrap has-left has-toggle">
                <input
                  className="auth-input"
                  type={showConfirm ? "text" : "password"}
                  placeholder="Repeat password"
                  value={form.confirmPassword}
                  onChange={(e) => update("confirmPassword", e.target.value)}
                  required
                />
                <span className="auth-input-icon"><MdLock size={17} /></span>
                <button type="button" className="auth-password-toggle" onClick={() => setShowConfirm(!showConfirm)} tabIndex={-1}>
                  {showConfirm ? <MdVisibilityOff size={18} /> : <MdVisibility size={18} />}
                </button>
              </div>
            </div>
          </div>
        </div>

        <button type="submit" className="auth-submit" disabled={loading}>
          {loading ? (
            <span className="auth-spinner" aria-hidden="true" />
          ) : null}
          {loading ? "Creating account..." : (
            <>
              Create account
              <MdArrowForward size={17} />
            </>
          )}
        </button>
      </form>

      <p className="auth-footer">
        Already have an account?{" "}
        <button type="button" className="auth-link" onClick={onSwitchToSignIn}>Sign in</button>
      </p>
    </>
  );
}
