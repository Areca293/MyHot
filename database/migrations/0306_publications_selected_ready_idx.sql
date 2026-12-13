CREATE INDEX CONCURRENTLY IF NOT EXISTS publications_selected_ready_idx ON publications (selected_ready_at) WHERE selection_candidate AND eligible AND visibility = 'public';
