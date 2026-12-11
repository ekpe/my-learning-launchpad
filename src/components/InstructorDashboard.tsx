import React, { useState, useEffect } from 'react';
import { collection, query, onSnapshot, getDocs } from 'firebase/firestore';
import { db } from '../firebase';
import { courses } from '../data/courses';
import { 
  Users, 
  BookOpen, 
  TrendingUp, 
  CheckCircle2, 
  Clock, 
  ChevronRight,
  Search,
  Filter,
  Loader2
} from 'lucide-react';
import { Button } from './ui/Button';
import { WebinarAdmin } from './admin/WebinarAdmin';
import { usePageMeta } from '../hooks/usePageMeta';
import { useAuth } from '../contexts/AuthContext';

/** Instructors land on their webinars first; the course overview is the second tab. */
export const InstructorDashboard = () => {
  const [tab, setTab] = useState<'webinars' | 'courses'>('webinars');
  const { profile } = useAuth();
  usePageMeta({ title: 'Instructor | MyLearningLaunchpad', description: 'Instructor tools.', path: '/instructor', noindex: true });
  const tabClass = (active: boolean) =>
    `rounded-full px-5 py-2 text-sm font-bold transition-colors ${active ? 'bg-blue-900 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}`;
  return (
    <div className="mx-auto max-w-7xl px-6 pb-20 pt-32">
      <h1 className="mb-2 text-4xl font-bold text-slate-900">Instructor</h1>
      <p className="mb-6 text-slate-600">Run your webinars, and see how learners are doing.</p>
      <div role="tablist" aria-label="Instructor sections" className="mb-6 flex gap-2">
        <button role="tab" aria-selected={tab === 'webinars'} className={tabClass(tab === 'webinars')} onClick={() => setTab('webinars')}>Webinars</button>
        <button role="tab" aria-selected={tab === 'courses'} className={tabClass(tab === 'courses')} onClick={() => setTab('courses')}>Courses</button>
      </div>
      {tab === 'webinars' ? (
        <div className="rounded-3xl border border-slate-100 bg-white shadow-sm" role="tabpanel">
          <WebinarAdmin role={profile?.role === 'ADMIN' ? 'ADMIN' : 'INSTRUCTOR'} />
        </div>
      ) : (
        <CourseOverview />
      )}
    </div>
  );
};

const CourseOverview = () => {
  const [enrollments, setEnrollments] = useState<any[]>([]);
  const [userProfiles, setUserProfiles] = useState<Record<string, any>>({});
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');

  useEffect(() => {
    // Fetch all enrollments
    const enrollmentsQuery = query(collection(db, 'enrollments'));
    const unsubscribeEnrollments = onSnapshot(enrollmentsQuery, (snapshot) => {
      const data = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      setEnrollments(data);
    }, () => setEnrollments([]));

    // Fetch all user profiles to map names
    const fetchProfiles = async () => {
      try {
        const profilesSnapshot = await getDocs(collection(db, 'users'));
        const profiles: Record<string, any> = {};
        profilesSnapshot.forEach(doc => {
          profiles[doc.id] = doc.data();
        });
        setUserProfiles(profiles);
      } catch {
        // Not every account may read every profile; show what we can instead of spinning forever.
      } finally {
        setLoading(false);
      }
    };

    fetchProfiles();

    return () => unsubscribeEnrollments();
  }, []);

  const stats = {
    totalStudents: Object.keys(userProfiles).length,
    totalEnrollments: enrollments.length,
    completedCourses: enrollments.filter(e => e.status === 'COMPLETED').length,
    avgProgress: enrollments.length > 0 
      ? Math.round(enrollments.reduce((acc, e) => acc + (e.progress || 0), 0) / enrollments.length) 
      : 0
  };

  const courseStats = courses.map(course => {
    const courseEnrollments = enrollments.filter(e => e.courseId === course.id);
    return {
      ...course,
      studentCount: courseEnrollments.length,
      avgProgress: courseEnrollments.length > 0
        ? Math.round(courseEnrollments.reduce((acc, e) => acc + (e.progress || 0), 0) / courseEnrollments.length)
        : 0
    };
  });

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="w-12 h-12 animate-spin text-blue-900" />
      </div>
    );
  }

  return (
    <div>

      {/* Stats Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 mb-12">
        {[
          { label: 'Total Students', value: stats.totalStudents, icon: Users, color: 'text-blue-600', bg: 'bg-blue-50' },
          { label: 'Total Enrollments', value: stats.totalEnrollments, icon: BookOpen, color: 'text-amber-600', bg: 'bg-amber-50' },
          { label: 'Avg. Progress', value: `${stats.avgProgress}%`, icon: TrendingUp, color: 'text-green-600', bg: 'bg-green-50' },
          { label: 'Completions', value: stats.completedCourses, icon: CheckCircle2, color: 'text-purple-600', bg: 'bg-purple-50' },
        ].map((stat, idx) => (
          <div key={idx} className="bg-white p-6 rounded-3xl border border-slate-100 shadow-sm">
            <div className={`w-12 h-12 ${stat.bg} ${stat.color} rounded-2xl flex items-center justify-center mb-4`}>
              <stat.icon className="w-6 h-6" />
            </div>
            <p className="text-sm font-bold text-slate-400 uppercase tracking-wider mb-1">{stat.label}</p>
            <p className="text-3xl font-bold text-slate-900">{stat.value}</p>
          </div>
        ))}
      </div>

      <div className="grid lg:grid-cols-3 gap-12">
        {/* Course Performance */}
        <div className="lg:col-span-2 space-y-8">
          <div className="flex items-center justify-between">
            <h2 className="text-2xl font-bold text-slate-900">Course Performance</h2>
            <Button variant="outline" size="sm" className="rounded-full">
              View All Reports
            </Button>
          </div>

          <div className="space-y-4">
            {courseStats.map(course => (
              <div key={course.id} className="bg-white p-6 rounded-3xl border border-slate-100 shadow-sm hover:shadow-md transition-shadow">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
                  <div className="flex items-center gap-4">
                    <div className="w-16 h-16 rounded-2xl overflow-hidden shrink-0">
                      <img src={course.image} alt={course.title} className="w-full h-full object-cover" referrerPolicy="no-referrer" />
                    </div>
                    <div>
                      <h3 className="font-bold text-slate-900 mb-1">{course.title}</h3>
                      <p className="text-xs text-slate-500 font-medium">{course.duration} • {course.studentCount} Students</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-8">
                    <div className="text-right">
                      <p className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-1">Avg. Progress</p>
                      <div className="flex items-center gap-3">
                        <div className="w-24 h-2 bg-slate-100 rounded-full overflow-hidden">
                          <div className="h-full bg-blue-900" style={{ width: `${course.avgProgress}%` }} />
                        </div>
                        <span className="text-sm font-bold text-slate-900">{course.avgProgress}%</span>
                      </div>
                    </div>
                    <ChevronRight className="w-5 h-5 text-slate-300" />
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Recent Activity */}
        <div className="space-y-8">
          <h2 className="text-2xl font-bold text-slate-900">Recent Enrollments</h2>
          <div className="bg-white rounded-3xl border border-slate-100 shadow-sm overflow-hidden">
            <div className="divide-y divide-slate-50">
              {enrollments.slice(0, 6).map((enrol, idx) => {
                const profile = userProfiles[enrol.userId];
                const course = courses.find(c => c.id === enrol.courseId);
                return (
                  <div key={idx} className="p-4 flex items-center gap-4 hover:bg-slate-50 transition-colors">
                    <div className="w-10 h-10 rounded-full bg-slate-100 flex items-center justify-center text-slate-400 font-bold">
                      {profile?.displayName?.[0] || profile?.email?.[0] || '?'}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-bold text-slate-900 truncate">
                        {profile?.displayName || profile?.email || 'Unknown User'}
                      </p>
                      <p className="text-xs text-slate-500 truncate">
                        Enrolled in {course?.title || 'Unknown Course'}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-[10px] font-bold text-blue-600 uppercase tracking-wider">
                        {enrol.status.replace('_', ' ')}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="p-4 bg-slate-50 border-t border-slate-100 text-center">
              <button className="text-sm font-bold text-blue-900 hover:text-blue-700 transition-colors">
                View All Activity
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
