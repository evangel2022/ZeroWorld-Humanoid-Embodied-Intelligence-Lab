import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from './AppShell';
import { DashboardPage } from '../pages/DashboardPage';
import { SimulationLabPage } from '../pages/SimulationLabPage';
import { TrainingCenterPage } from '../pages/TrainingCenterPage';
import { EnvironmentStudioPage } from '../pages/EnvironmentStudioPage';
import { EvaluationCenterPage } from '../pages/EvaluationCenterPage';
import { ExperimentsPage } from '../pages/ExperimentsPage';
import { ExperimentDetailPage } from '../pages/ExperimentDetailPage';

/** Route table shared by the browser router and the test memory router. */
export function AppRoutes() {
  return (
    <Routes>
      <Route path="/" element={<AppShell />}>
        <Route index element={<DashboardPage />} />
        <Route path="simulation" element={<SimulationLabPage />} />
        <Route path="training" element={<TrainingCenterPage />} />
        <Route path="environment" element={<EnvironmentStudioPage />} />
        <Route path="evaluation" element={<EvaluationCenterPage />} />
        <Route path="experiments" element={<ExperimentsPage />} />
        <Route path="experiments/:experimentId" element={<ExperimentDetailPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

export function AppRouter() {
  return (
    <BrowserRouter>
      <AppRoutes />
    </BrowserRouter>
  );
}
